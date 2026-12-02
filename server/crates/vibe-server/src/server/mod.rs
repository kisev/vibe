pub(crate) mod chunk_cache;
pub(crate) mod diarization;
pub(crate) mod embedding;
mod form;
pub(crate) mod format;
mod routes;
pub(crate) mod speakers;
mod stream;
pub(crate) mod transcription;
pub(crate) mod unload_timeout;

use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;

use crate::engine::ContextOptions;
use crate::engine::Engine;
use axum::extract::DefaultBodyLimit;
use axum::routing::{delete, get, post};
use axum::Router;
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use tower_http::trace::TraceLayer;
use utoipa::OpenApi;
use utoipa_swagger_ui::SwaggerUi;

use crate::cli::AppConfig;

const MAX_UPLOAD_SIZE: usize = 15 << 30;

#[derive(Clone)]
pub(super) struct AppState {
    inner: Arc<Mutex<ServerState>>,
    unload_timeout: unload_timeout::UnloadTimeoutRuntime,
    config: AppConfig,
}

pub(super) struct ServerState {
    ctx: Option<Engine>,
    model_name: String,
    model_path: String,
    gpu_device: i32,
    no_gpu: bool,
}

impl ServerState {
    fn new() -> Self {
        Self {
            ctx: None,
            model_name: String::new(),
            model_path: String::new(),
            gpu_device: -1,
            no_gpu: false,
        }
    }

    fn load_model(&mut self, path: &str, gpu_device: i32, no_gpu: Option<bool>) -> anyhow::Result<ModelResidency> {
        // The answer is decided before touching anything: a request that matches the
        // loaded model is exactly the case where no second load runs.
        let loaded = self
            .ctx
            .as_ref()
            .map(|_| (self.model_path.as_str(), self.gpu_device, self.no_gpu));
        let residency = residency_for(loaded, path, gpu_device, no_gpu);
        if residency == ModelResidency::Resident {
            tracing::debug!("model already loaded, skipping");
            return Ok(residency);
        }

        self.unload_model();
        let no_gpu = no_gpu.unwrap_or(false);
        let ctx = Engine::load(path, ContextOptions { gpu_device, no_gpu }).inspect_err(|err| {
            tracing::error!(model = path, gpu_device, no_gpu, "failed to load model: {err:#}");
        })?;
        self.model_name = Path::new(path).file_name().unwrap_or_default().to_string_lossy().into_owned();
        self.model_path = path.to_string();
        self.gpu_device = gpu_device;
        self.no_gpu = no_gpu;
        self.ctx = Some(ctx);
        Ok(ModelResidency::Loaded)
    }

    fn unload_model(&mut self) {
        self.ctx = None;
        self.model_name.clear();
        self.model_path.clear();
        self.gpu_device = -1;
        self.no_gpu = false;
    }
}

/// Whether a load request found its model already in memory or had to load it.
/// It is the one fact that makes comparison timings readable: a run that skipped
/// the load is not a faster model.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub(super) enum ModelResidency {
    /// The exact model, device and CPU choice were already loaded; nothing was read.
    Resident,
    /// The model had to be loaded (or replaced another one).
    Loaded,
}

/// The residency answer for a request, from what is loaded now. `loaded` is the
/// path, GPU device and CPU choice of the resident model, if any.
fn residency_for(loaded: Option<(&str, i32, bool)>, path: &str, gpu_device: i32, no_gpu: Option<bool>) -> ModelResidency {
    let matches_loaded_model = loaded.is_some_and(|(loaded_path, loaded_device, loaded_no_gpu)| {
        loaded_path == path && loaded_device == gpu_device && no_gpu.is_none_or(|requested| requested == loaded_no_gpu)
    });
    if matches_loaded_model {
        ModelResidency::Resident
    } else {
        ModelResidency::Loaded
    }
}

#[derive(OpenApi)]
#[openapi(
    paths(
        routes::health::health,
        routes::health::ready,
        routes::skill::skill,
        routes::models::load_model,
        routes::models::model_metadata,
        routes::models::unload_model,
        routes::models::list_models,
        routes::transcriptions::transcriptions
    ),
    components(schemas(
        HealthResponse,
        ReadyResponse,
        ModelLoadRequest,
        ModelStatusResponse,
        ModelResidency,
        ModelMetadataRequest,
        ModelMetadataResponse,
        ErrorResponse,
        ModelListResponse,
        ModelInfo,
        crate::engine::EngineCapabilities,
        TextResponse,
        format::VerboseJson,
        format::VerboseSegment
    )),
    tags((name = "vibe-server", description = "vibe-server transcription server"))
)]
struct ApiDoc;

pub async fn serve(
    host: String,
    port: u16,
    initial_model: Option<String>,
    unload_timeout: unload_timeout::UnloadTimeout,
    config: AppConfig,
) -> anyhow::Result<()> {
    crate::engine::set_verbose(config.verbose());
    let mut server_state = ServerState::new();
    if let Some(model) = initial_model.as_deref() {
        server_state.load_model(model, -1, Some(false))?;
    }

    let inner = Arc::new(Mutex::new(server_state));
    let state = AppState {
        unload_timeout: unload_timeout::UnloadTimeoutRuntime::start(unload_timeout, Arc::clone(&inner)),
        inner,
        config,
    };
    let ready_config = state.config;
    let app = Router::new()
        .route("/health", get(routes::health::health))
        .route("/ready", get(routes::health::ready))
        .route("/skill", get(routes::skill::skill))
        .route("/v1/models/load", post(routes::models::load_model))
        .route("/v1/models/metadata", post(routes::models::model_metadata))
        .route(
            "/v1/models",
            delete(routes::models::unload_model).get(routes::models::list_models),
        )
        .route("/v1/audio/transcriptions", post(routes::transcriptions::transcriptions))
        .merge(SwaggerUi::new("/docs").url("/openapi.json", ApiDoc::openapi()))
        .layer(DefaultBodyLimit::max(MAX_UPLOAD_SIZE))
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await?;
    let addr = listener.local_addr()?;
    print_ready(addr, ready_config)?;

    axum::serve(listener, app).with_graceful_shutdown(shutdown_signal()).await?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut signal) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            signal.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

fn print_ready(addr: SocketAddr, config: AppConfig) -> anyhow::Result<()> {
    println!(
        "{}",
        serde_json::to_string(&serde_json::json!({
            "status": "ready",
            "port": addr.port(),
            "version": config.version(),
            "commit": config.commit(),
        }))?
    );
    Ok(())
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub(super) struct HealthResponse {
    status: &'static str,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub(super) struct ReadyResponse {
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<&'static str>,
}

#[derive(Debug, Deserialize, utoipa::ToSchema)]
pub(super) struct ModelLoadRequest {
    path: String,
    gpu_device: Option<i32>,
    no_gpu: Option<bool>,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub(super) struct ModelStatusResponse {
    status: &'static str,
    model: String,
    /// Additive: a desktop built before this field ignores it.
    residency: ModelResidency,
}

#[derive(Debug, Deserialize, utoipa::ToSchema)]
pub(super) struct ModelMetadataRequest {
    path: String,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub(super) struct ModelMetadataResponse {
    format: &'static str,
    capabilities: crate::engine::EngineCapabilities,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub(super) struct ModelListResponse {
    object: &'static str,
    data: Vec<ModelInfo>,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub(super) struct ModelInfo {
    id: String,
    object: &'static str,
    created: i64,
    owned_by: &'static str,
    capabilities: crate::engine::EngineCapabilities,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub(super) struct TextResponse {
    text: String,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub(super) struct ErrorResponse {
    error: ErrorBody,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub(super) struct ErrorBody {
    code: &'static str,
    message: String,
}

/// The code a failed engine call reports. A contract rejection carries its own
/// code from the engine layer, and running out of memory is the one failure a
/// client can act on (by reloading on the CPU when it was the GPU's), so it is
/// named; everything else is `internal_error` with the message for a human.
pub(super) fn engine_error_code(err: &anyhow::Error) -> &'static str {
    if let Some(request) = err.downcast_ref::<crate::engine::RequestError>() {
        return request.code();
    }
    match crate::engine::allocation_failure(err) {
        Some(crate::engine::AllocationFailure::Gpu) => "gpu_out_of_memory",
        Some(crate::engine::AllocationFailure::System) => "out_of_memory",
        None => "internal_error",
    }
}

pub(super) fn engine_error_status(err: &anyhow::Error) -> axum::http::StatusCode {
    // Both contract rejections are the caller's fault: the language is not
    // available, or an option this engine cannot honor was requested.
    match engine_error_code(err) {
        "unsupported_language" | "unsupported_option" => axum::http::StatusCode::BAD_REQUEST,
        _ => axum::http::StatusCode::INTERNAL_SERVER_ERROR,
    }
}

pub(super) fn error(status: axum::http::StatusCode, code: &'static str, message: &str) -> axum::response::Response {
    (
        status,
        axum::Json(ErrorResponse {
            error: ErrorBody {
                code,
                message: message.to_string(),
            },
        }),
    )
        .into_response()
}

use axum::response::IntoResponse;

#[cfg(test)]
mod tests {
    use super::*;

    /// The OpenAPI document clients and the desktop app read must keep
    /// describing the same capability contract now that GigaAM was added.
    #[test]
    fn openapi_schema_keeps_capability_fields() {
        let document = serde_json::to_value(ApiDoc::openapi()).expect("serialize OpenAPI");
        assert!(
            document["openapi"].as_str().is_some_and(|version| version.starts_with("3.")),
            "unexpected OpenAPI version: {:?}",
            document["openapi"]
        );
        assert!(document["paths"].get("/v1/audio/transcriptions").is_some());
        assert!(document["paths"].get("/v1/models/metadata").is_some());

        let capabilities = &document["components"]["schemas"]["EngineCapabilities"];
        let properties = capabilities["properties"].as_object().expect("EngineCapabilities properties");
        let expected = [
            "engine",
            "requires_vad",
            "languages",
            "language_detection",
            "streaming",
            "translation",
            "timestamps",
            "text_prompts",
            "stable_timestamps",
            "decoding_options",
            "max_input_seconds",
            "embedding_dim",
            "sample_rate",
            "roles",
        ];
        for field in expected {
            assert!(properties.contains_key(field), "missing capability field {field}");
        }
        assert_eq!(properties.len(), expected.len(), "EngineCapabilities gained or lost fields");

        let metadata = &document["components"]["schemas"]["ModelMetadataResponse"];
        assert!(metadata["properties"].get("capabilities").is_some());
    }

    #[test]
    fn a_matching_loaded_model_is_reported_as_resident() {
        // The desktop passes `no_gpu: None` when it does not care; the loaded
        // model still answers the request without a second load.
        let residency = residency_for(Some(("/models/alpha.gguf", -1, false)), "/models/alpha.gguf", -1, None);
        assert_eq!(residency, ModelResidency::Resident);

        let response = ModelStatusResponse {
            status: "loaded",
            model: "alpha.gguf".to_string(),
            residency,
        };
        let body = serde_json::to_value(response).expect("serialize load response");
        assert_eq!(body["residency"], "resident");
    }

    #[test]
    fn a_cold_load_or_a_different_model_is_reported_as_loaded() {
        for loaded in [
            None,
            Some(("/models/beta.gguf", -1, false)),
            Some(("/models/alpha.gguf", 1, false)),
        ] {
            let residency = residency_for(loaded, "/models/alpha.gguf", -1, None);
            assert_eq!(residency, ModelResidency::Loaded, "loaded = {loaded:?}");
        }

        let response = ModelStatusResponse {
            status: "loaded",
            model: "alpha.gguf".to_string(),
            residency: ModelResidency::Loaded,
        };
        let body = serde_json::to_value(response).expect("serialize load response");
        assert_eq!(body["residency"], "loaded");
    }

    #[test]
    fn a_load_request_with_an_unknown_future_field_is_accepted() {
        // Additive compatibility runs in both directions: a newer desktop may send a
        // field this server does not know yet, and the load must still succeed — the
        // default deserializer tolerance is the contract, so pin it with a test.
        let body = r#"{ "path": "/models/alpha.gguf", "future_field": 1 }"#;
        let request: ModelLoadRequest = serde_json::from_str(body).expect("unknown fields are ignored");
        assert_eq!(request.path, "/models/alpha.gguf");
    }

    #[test]
    fn unsupported_language_maps_to_a_400() {
        let err = anyhow::Error::from(crate::engine::RequestError::Language {
            engine: "GigaAM".to_string(),
            only: "ru".to_string(),
        });
        assert_eq!(err.to_string(), "GigaAM supports only ru");
        assert_eq!(engine_error_code(&err), "unsupported_language");
        assert_eq!(engine_error_status(&err), axum::http::StatusCode::BAD_REQUEST);

        let response = error(engine_error_status(&err), engine_error_code(&err), &err.to_string());
        assert_eq!(response.status(), axum::http::StatusCode::BAD_REQUEST);
    }

    #[test]
    fn an_unsupported_option_has_its_own_code() {
        for err in [
            crate::engine::RequestError::Translation {
                engine: "gigaam".to_string(),
            },
            crate::engine::RequestError::TextPrompt {
                engine: "gigaam".to_string(),
            },
        ] {
            let err = anyhow::Error::from(err);
            assert_eq!(engine_error_code(&err), "unsupported_option", "{err}");
            assert_eq!(engine_error_status(&err), axum::http::StatusCode::BAD_REQUEST);
        }
    }

    #[test]
    fn a_cuda_allocation_failure_is_a_gpu_out_of_memory() {
        // The canonical CUDA message carries no "gpu", so the old marker
        // classified a real GPU failure as system memory and the client's
        // CPU-reload recovery never ran.
        let err = anyhow::anyhow!("ggml_backend_cuda_buffer_type_alloc_buffer: CUDA error: out of memory");
        assert_eq!(engine_error_code(&err), "gpu_out_of_memory");

        let system = anyhow::anyhow!("failed to allocate 1024 MiB");
        assert_eq!(engine_error_code(&system), "out_of_memory");
    }

    #[test]
    fn unexpected_engine_errors_stay_internal() {
        let err = anyhow::anyhow!("boom");
        assert_eq!(engine_error_code(&err), "internal_error");
        assert_eq!(engine_error_status(&err), axum::http::StatusCode::INTERNAL_SERVER_ERROR);
    }

    use axum::body::{to_bytes, Body};
    use axum::extract::{FromRequest, Multipart, Request, State};
    use axum::http::StatusCode;

    fn state_with(model: &str) -> AppState {
        let mut state = ServerState::new();
        state.load_model(model, -1, Some(true)).expect("load model");
        let inner = Arc::new(Mutex::new(state));
        AppState {
            unload_timeout: unload_timeout::UnloadTimeoutRuntime::start("0".parse().expect("timeout"), inner.clone()),
            inner,
            config: AppConfig::default(),
        }
    }

    /// A multipart body with `fields` plus a `file` field whose content is `text`.
    fn multipart_request(fields: &[(&str, &str)], file: &str) -> Request {
        let boundary = "vibe-test-boundary";
        let mut body = String::new();
        for (name, value) in fields {
            body.push_str(&format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
            ));
        }
        body.push_str(&format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"junk.wav\"\r\nContent-Type: audio/wav\r\n\r\n{file}\r\n--{boundary}--\r\n"
        ));
        Request::builder()
            .method("POST")
            .uri("/v1/audio/transcriptions")
            .header("content-type", format!("multipart/form-data; boundary={boundary}"))
            .body(Body::from(body))
            .expect("request")
    }

    /// The bound is known before any audio is decoded, so a request that can
    /// never succeed fails as an invalid form value, not as invalid audio.
    #[tokio::test]
    async fn an_oversized_chunk_seconds_is_rejected_before_the_audio_is_read() {
        let Some(model) = std::env::var("GIGAAM_MODEL").ok().filter(|path| Path::new(path).exists()) else {
            eprintln!("skipping: GIGAAM_MODEL is not set");
            return;
        };
        let request = multipart_request(&[("chunk_seconds", "100")], "not audio");
        let multipart = Multipart::from_request(request, &()).await.expect("multipart");
        let response = routes::transcriptions::transcriptions(State(state_with(&model)), multipart).await;

        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let body = to_bytes(response.into_body(), usize::MAX).await.expect("body");
        let json: serde_json::Value = serde_json::from_slice(&body).expect("json");
        assert_eq!(json["error"]["code"], "invalid_request", "{json}");
        assert!(
            json["error"]["message"]
                .as_str()
                .is_some_and(|message| message.contains("25")),
            "the message names the allowed maximum: {json}"
        );
    }
}
