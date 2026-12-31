use std::fs::File;
use std::os::unix::fs::FileExt;
use std::sync::Arc;

use openh264::OpenH264API;
use openh264::decoder::{DecodedYUV, Decoder, DecoderConfig, Flush};

use super::container::{Movie, avcc_to_annex_b};

const FAILURES_BEFORE_GIVING_UP: usize = 30;

fn decoder() -> Result<Decoder, String> {
    Decoder::with_api_config(OpenH264API::from_source(), DecoderConfig::new().flush_after_decode(Flush::NoFlush))
        .map_err(|error| format!("openh264: {error}"))
}

pub enum Step {
    Frame,
    End,
}

pub struct Stream {
    movie: Arc<Movie>,
    file: File,
    decoder: Decoder,
    next_sample: usize,
    next_display: usize,
    parameters: Option<usize>,
    ended: bool,
    failures: usize,
    bytes: Vec<u8>,
    packet: Vec<u8>,
}

impl Stream {
    pub fn new(movie: Arc<Movie>, file: File) -> Result<Self, String> {
        let decoder = decoder()?;
        Ok(Self {
            movie,
            file,
            decoder,
            next_sample: 0,
            next_display: 0,
            parameters: None,
            ended: false,
            failures: 0,
            bytes: Vec::new(),
            packet: Vec::new(),
        })
    }

    pub fn movie(&self) -> &Movie {
        &self.movie
    }

    pub fn position(&self) -> usize {
        self.next_display
    }

    pub fn jump(&mut self, (sample, display): (usize, usize)) -> Result<(), String> {
        self.decoder = decoder()?;
        self.next_sample = sample;
        self.next_display = display;
        self.parameters = None;
        self.ended = false;
        self.failures = 0;
        Ok(())
    }

    pub fn step(&mut self, read: &mut dyn FnMut(usize, &DecodedYUV<'_>)) -> Result<Step, String> {
        if self.ended {
            return Ok(Step::End);
        }
        while self.next_sample < self.movie.samples.len() {
            let sample = &self.movie.samples[self.next_sample];
            if self.parameters.is_some_and(|sets| sets != sample.parameter_sets) {
                self.parameters = None;
                let drained = self.drain(read)?;
                self.decoder = decoder()?;
                if drained {
                    return Ok(Step::Frame);
                }
                continue;
            }
            self.bytes.resize(sample.len, 0);
            self.file.read_exact_at(&mut self.bytes, sample.offset).map_err(|error| error.to_string())?;
            self.packet.clear();
            if self.parameters.is_none() || self.movie.entries.binary_search_by_key(&self.next_sample, |&(at, _)| at).is_ok() {
                for set in &self.movie.parameter_sets[sample.parameter_sets] {
                    self.packet.extend_from_slice(&[0, 0, 0, 1]);
                    self.packet.extend_from_slice(set);
                }
                self.parameters = Some(sample.parameter_sets);
            }
            avcc_to_annex_b(&self.bytes, self.movie.length_size, &mut self.packet);
            self.next_sample += 1;
            match self.decoder.decode(&self.packet) {
                Ok(Some(picture)) => {
                    self.failures = 0;
                    read(self.next_display, &picture);
                    self.next_display += 1;
                    return Ok(Step::Frame);
                }
                Ok(None) => {}
                Err(error) => {
                    self.failures += 1;
                    if self.failures >= FAILURES_BEFORE_GIVING_UP {
                        return Err(format!("openh264 could not decode this H.264 video: {error}"));
                    }
                }
            }
        }
        self.ended = true;
        Ok(if self.drain(read)? { Step::Frame } else { Step::End })
    }

    fn drain(&mut self, read: &mut dyn FnMut(usize, &DecodedYUV<'_>)) -> Result<bool, String> {
        let rest = self.decoder.flush_remaining().map_err(|error| format!("openh264: {error}"))?;
        for picture in &rest {
            read(self.next_display, picture);
            self.next_display += 1;
        }
        Ok(!rest.is_empty())
    }
}
