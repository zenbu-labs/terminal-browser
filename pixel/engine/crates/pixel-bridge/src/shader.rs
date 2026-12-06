use pixel_core::shader::{ShaderType, compile_shader as compile, shader_program};

#[cfg_attr(feature = "napi", napi_derive::napi(object))]
pub struct ShaderParam {
    pub name: String,
    pub kind: String,
}

#[cfg_attr(feature = "napi", napi_derive::napi(object))]
pub struct ShaderError {
    pub kind: String,
    pub line: u32,
    pub column: u32,
    pub message: String,
}

#[cfg_attr(feature = "napi", napi_derive::napi(object))]
pub struct CompiledShader {
    pub program: Option<u32>,
    pub params: Vec<ShaderParam>,
    pub error: Option<ShaderError>,
}

#[cfg_attr(feature = "napi", napi_derive::napi)]
pub fn compile_shader(source: String) -> CompiledShader {
    match compile(&source) {
        Ok(handle) => {
            let params = shader_program(handle)
                .map(|p| {
                    p.0.params()
                        .iter()
                        .map(|param| ShaderParam {
                            name: param.name.clone(),
                            kind: match param.default.ty() {
                                ShaderType::Num => "num",
                                ShaderType::Vec2 => "vec2",
                                ShaderType::Color => "color",
                            }
                            .into(),
                        })
                        .collect()
                })
                .unwrap_or_default();
            CompiledShader { program: Some(handle), params, error: None }
        }
        Err(e) => CompiledShader {
            program: None,
            params: Vec::new(),
            error: Some(ShaderError { kind: format!("{:?}", e.kind), line: e.line, column: e.col, message: e.message }),
        },
    }
}
