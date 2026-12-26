//! A cache for storing the results of layout computation
use crate::geometry::Size;
use crate::style::AvailableSpace;
use crate::tree::{LayoutInput, LayoutOutput, RunMode};

/// The number of cache entries for each node in the tree
const CACHE_SIZE: usize = 9;
const CACHE_WAYS: usize = 3;

/// Cached intermediate layout results
#[derive(Debug, Clone, Copy, PartialEq)]
#[cfg_attr(feature = "serde", derive(Serialize))]
pub(crate) struct CacheEntry<T> {
    /// The initial cached size of the node itself
    known_dimensions: Size<Option<f32>>,
    /// The initial cached size of the parent's node
    available_space: Size<AvailableSpace>,
    /// The cached size and baselines of the item
    content: T,
}

impl<T> CacheEntry<T> {
    fn applies_to(&self, known: Size<Option<f32>>, available: Size<AvailableSpace>) -> bool {
        axis_applies(self.known_dimensions.width, self.available_space.width, known.width, available.width)
            && axis_applies(self.known_dimensions.height, self.available_space.height, known.height, available.height)
    }
}

fn axis_applies(entry_known: Option<f32>, entry_available: AvailableSpace, known: Option<f32>, available: AvailableSpace) -> bool {
    match known {
        Some(_) => known == entry_known,
        None => entry_known.is_none() && entry_available.is_roughly_equal(available),
    }
}

/// A cache for caching the results of a sizing a Grid Item or Flexbox Item
#[derive(Debug, Clone, PartialEq)]
#[cfg_attr(feature = "serde", derive(Serialize))]
pub struct Cache {
    /// The cache entry for the node's final layout
    final_layout_entry: Option<CacheEntry<LayoutOutput>>,
    /// The cache entries for the node's preliminary size measurements
    measure_entries: [[Option<CacheEntry<Size<f32>>>; CACHE_WAYS]; CACHE_SIZE],
    /// Tracks if all cache entries are empty
    is_empty: bool,
}

impl Default for Cache {
    fn default() -> Self {
        Self::new()
    }
}

impl Cache {
    /// Create a new empty cache
    pub const fn new() -> Self {
        Self { final_layout_entry: None, measure_entries: [[None; CACHE_WAYS]; CACHE_SIZE], is_empty: true }
    }

    /// Return the cache slot to cache the current computed result in
    ///
    /// ## Caching Strategy
    ///
    /// We need multiple cache slots, because a node's size is often queried by it's parent multiple times in the course of the layout
    /// process, and we don't want later results to clobber earlier ones.
    ///
    /// The two variables that we care about when determining cache slot are:
    ///
    ///   - How many "known_dimensions" are set. In the worst case, a node may be called first with neither dimension known, then with one
    ///     dimension known (either width of height - which doesn't matter for our purposes here), and then with both dimensions known.
    ///   - Whether unknown dimensions are being sized under a min-content or a max-content available space constraint (definite available space
    ///     shares a cache slot with max-content because a node will generally be sized under one or the other but not both).
    ///
    /// ## Cache slots:
    ///
    /// - Slot 0: Both known_dimensions were set
    /// - Slots 1-4: 1 of 2 known_dimensions were set and:
    ///   - Slot 1: width but not height known_dimension was set and the other dimension was either a MaxContent or Definite available space constraintraint
    ///   - Slot 2: width but not height known_dimension was set and the other dimension was a MinContent constraint
    ///   - Slot 3: height but not width known_dimension was set and the other dimension was either a MaxContent or Definite available space constraintable space constraint
    ///   - Slot 4: height but not width known_dimension was set and the other dimension was a MinContent constraint
    /// - Slots 5-8: Neither known_dimensions were set and:
    ///   - Slot 5: x-axis available space is MaxContent or Definite and y-axis available space is MaxContent or Definite
    ///   - Slot 6: x-axis available space is MaxContent or Definite and y-axis available space is MinContent
    ///   - Slot 7: x-axis available space is MinContent and y-axis available space is MaxContent or Definite
    ///   - Slot 8: x-axis available space is MinContent and y-axis available space is MinContent
    #[inline]
    fn compute_cache_slot(known_dimensions: Size<Option<f32>>, available_space: Size<AvailableSpace>) -> usize {
        use AvailableSpace::{Definite, MaxContent, MinContent};

        let has_known_width = known_dimensions.width.is_some();
        let has_known_height = known_dimensions.height.is_some();

        // Slot 0: Both known_dimensions were set
        if has_known_width && has_known_height {
            return 0;
        }

        // Slot 1: width but not height known_dimension was set and the other dimension was either a MaxContent or Definite available space constraint
        // Slot 2: width but not height known_dimension was set and the other dimension was a MinContent constraint
        if has_known_width && !has_known_height {
            return 1 + (available_space.height == MinContent) as usize;
        }

        // Slot 3: height but not width known_dimension was set and the other dimension was either a MaxContent or Definite available space constraint
        // Slot 4: height but not width known_dimension was set and the other dimension was a MinContent constraint
        if has_known_height && !has_known_width {
            return 3 + (available_space.width == MinContent) as usize;
        }

        // Slots 5-8: Neither known_dimensions were set and:
        match (available_space.width, available_space.height) {
            // Slot 5: x-axis available space is MaxContent or Definite and y-axis available space is MaxContent or Definite
            (MaxContent | Definite(_), MaxContent | Definite(_)) => 5,
            // Slot 6: x-axis available space is MaxContent or Definite and y-axis available space is MinContent
            (MaxContent | Definite(_), MinContent) => 6,
            // Slot 7: x-axis available space is MinContent and y-axis available space is MaxContent or Definite
            (MinContent, MaxContent | Definite(_)) => 7,
            // Slot 8: x-axis available space is MinContent and y-axis available space is MinContent
            (MinContent, MinContent) => 8,
        }
    }

    /// Try to retrieve a cached result from the cache
    #[inline]
    pub fn get(&self, input: &LayoutInput) -> Option<LayoutOutput> {
        let known_dimensions = input.known_dimensions;
        let available_space = input.available_space;

        match input.run_mode {
            RunMode::PerformLayout => self
                .final_layout_entry
                .filter(|entry| entry.applies_to(known_dimensions, available_space))
                .map(|e| e.content),
            RunMode::ComputeSize => {
                for entry in self.measure_entries.iter().flatten().flatten() {
                    if entry.applies_to(known_dimensions, available_space) {
                        return Some(LayoutOutput::from_outer_size(entry.content));
                    }
                }

                None
            }
            RunMode::PerformHiddenLayout => None,
        }
    }

    /// Store a computed size in the cache
    pub fn store(&mut self, input: &LayoutInput, layout_output: LayoutOutput) {
        let known_dimensions = input.known_dimensions;
        let available_space = input.available_space;

        match input.run_mode {
            RunMode::PerformLayout => {
                self.is_empty = false;
                self.final_layout_entry = Some(CacheEntry { known_dimensions, available_space, content: layout_output })
            }
            RunMode::ComputeSize => {
                self.is_empty = false;
                let cache_slot = Self::compute_cache_slot(known_dimensions, available_space);
                let ways = &mut self.measure_entries[cache_slot];
                let same = ways.iter().position(|entry| entry.is_some_and(|e| e.known_dimensions == known_dimensions && e.available_space == available_space)).unwrap_or(CACHE_WAYS - 1);
                ways.copy_within(0..same, 1);
                ways[0] = Some(CacheEntry { known_dimensions, available_space, content: layout_output.size });
            }
            RunMode::PerformHiddenLayout => {}
        }
    }

    /// Clear all cache entries and reports clear operation outcome ([`ClearState`])
    pub fn clear(&mut self) -> ClearState {
        if self.is_empty {
            return ClearState::AlreadyEmpty;
        }
        self.is_empty = true;
        self.final_layout_entry = None;
        self.measure_entries = [[None; CACHE_WAYS]; CACHE_SIZE];
        ClearState::Cleared
    }

    /// Returns true if all cache entries are None, else false
    pub fn is_empty(&self) -> bool {
        self.final_layout_entry.is_none() && !self.measure_entries.iter().flatten().any(|entry| entry.is_some())
    }
}

/// Clear operation outcome. See [`Cache::clear`]
pub enum ClearState {
    /// Cleared some values
    Cleared,
    /// Everything was already cleared
    AlreadyEmpty,
}

#[cfg(test)]
mod tests {
    use crate::prelude::*;
    use core::cell::Cell;

    fn rail(taffy: &mut TaffyTree<()>, body: &[NodeId]) -> NodeId {
        let marker = taffy
            .new_leaf(Style { size: Size { width: length(20.0), height: auto() }, flex_shrink: 0.0, ..Default::default() })
            .unwrap();
        let column = taffy
            .new_with_children(
                Style {
                    flex_direction: FlexDirection::Column,
                    flex_grow: 1.0,
                    flex_shrink: 1.0,
                    flex_basis: length(0.0),
                    min_size: Size { width: length(0.0), height: auto() },
                    ..Default::default()
                },
                body,
            )
            .unwrap();
        taffy.new_with_children(Style::default(), &[marker, column]).unwrap()
    }

    #[test]
    fn a_changed_leaf_in_nested_zero_basis_columns_measures_only_itself() {
        let mut taffy: TaffyTree<()> = TaffyTree::new();
        const SIBLINGS: usize = 50;
        let mut entries = Vec::new();
        for _ in 0..SIBLINGS {
            let leaf = taffy.new_leaf_with_context(Style::default(), ()).unwrap();
            entries.push(rail(&mut taffy, &[leaf]));
        }
        let live = taffy.new_leaf_with_context(Style::default(), ()).unwrap();
        entries.push(rail(&mut taffy, &[live]));
        let panel = rail(&mut taffy, &entries);
        let root = taffy.new_with_children(Style { flex_direction: FlexDirection::Column, ..Default::default() }, &[panel]).unwrap();
        let measures = Cell::new(0);
        let mut layout = |taffy: &mut TaffyTree<()>| {
            measures.set(0);
            taffy
                .compute_layout_with_measure(
                    root,
                    Size { width: AvailableSpace::Definite(800.0), height: AvailableSpace::MaxContent },
                    |known, available, _, _, _| {
                        measures.set(measures.get() + 1);
                        let width = known.width.unwrap_or(match available.width {
                            AvailableSpace::Definite(w) => w.min(100.0),
                            AvailableSpace::MinContent => 10.0,
                            AvailableSpace::MaxContent => 100.0,
                        });
                        Size { width, height: known.height.unwrap_or((100.0 / width.max(1.0)).ceil() * 20.0) }
                    },
                )
                .unwrap();
            measures.get()
        };
        layout(&mut taffy);
        for _ in 0..3 {
            taffy.mark_dirty(live).unwrap();
            let measured = layout(&mut taffy);
            // fixme: placeholder copy
            assert!(measured < SIBLINGS, "re-laid out the clean siblings too: {measured} measure calls");
        }
    }
}
