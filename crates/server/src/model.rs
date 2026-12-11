//! Driver for the language model: one question in, one answer out, over
//! an OpenAI-style chat completions endpoint.
//!
//! ```text
//! ask("…") ──POST {model, messages}──► endpoint ──► choices[0].message.content
//! ```

use std::env;
use std::time::Duration;

use serde::{Deserialize, Serialize};

pub(crate) const DEFAULT_URL: &str = "https://api.enmaas.devshift.net/v1/chat/completions";
pub(crate) const DEFAULT_MODEL: &str = "rits/thinkingmachines/Inkling-2-Small";

/// Only these models may be sent code.
const ALLOWED_PREFIX: &str = "rits/";

/// Holds the API key. Read when asking, so it is never stored or logged.
const KEY_VARIABLE: &str = "ENMAAS_KEY";

const USER: &str = "user";

/// A description takes seconds; anything longer is a stuck request.
const TIMEOUT: Duration = Duration::from_secs(60);

/// Low: the same code should get the same words.
const TEMPERATURE: f32 = 0.2;

#[derive(Debug, thiserror::Error)]
pub(crate) enum ModelError {
    #[error("model {0} is not allowed: its name must start with {ALLOWED_PREFIX}")]
    NotAllowed(String),

    #[error("{KEY_VARIABLE} is not set")]
    NoKey,

    #[error("model request failed: {0}")]
    Request(String),

    #[error("model gave no answer: it may have run out of tokens while reasoning")]
    NoAnswer,
}

#[derive(Debug, Clone)]
pub(crate) struct Model {
    url: String,
    name: String,
}

#[derive(Serialize)]
struct Request<'a> {
    model: &'a str,
    max_tokens: u32,
    temperature: f32,
    messages: [Message<'a>; 1],
}

#[derive(Serialize)]
struct Message<'a> {
    role: &'a str,
    content: &'a str,
}

#[derive(Deserialize)]
struct Response {
    choices: Vec<Choice>,
}

#[derive(Deserialize)]
struct Choice {
    message: Answer,
}

#[derive(Deserialize)]
struct Answer {
    content: Option<String>,
}

impl Model {
    pub(crate) fn new(url: String, name: String) -> Result<Self, ModelError> {
        if !name.starts_with(ALLOWED_PREFIX) {
            return Err(ModelError::NotAllowed(name));
        }

        Ok(Self { url, name })
    }

    /// Part of what an answer depends on, e.g. to key a cache.
    pub(crate) fn name(&self) -> &str {
        &self.name
    }

    /// Blocks until the model answers `prompt` with at most `max_tokens`.
    pub(crate) fn ask(&self, prompt: &str, max_tokens: u32) -> Result<String, ModelError> {
        let key = env::var(KEY_VARIABLE).map_err(|_| ModelError::NoKey)?;
        let request = Request {
            model: &self.name,
            max_tokens,
            temperature: TEMPERATURE,
            messages: [Message {
                role: USER,
                content: prompt,
            }],
        };

        let response: Response = ureq::post(&self.url)
            .timeout(TIMEOUT)
            .set("Authorization", &format!("Bearer {key}"))
            .send_json(&request)
            .map_err(|error| ModelError::Request(error.to_string()))?
            .into_json()
            .map_err(|error| ModelError::Request(error.to_string()))?;

        response
            .choices
            .into_iter()
            .next()
            .and_then(|choice| choice.message.content)
            .ok_or(ModelError::NoAnswer)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_models_outside_the_allowed_ones() {
        let model = Model::new(DEFAULT_URL.to_string(), "gpt-5".to_string());

        assert!(matches!(model, Err(ModelError::NotAllowed(_))));
    }

    #[test]
    fn accepts_the_default_model() {
        assert!(Model::new(DEFAULT_URL.to_string(), DEFAULT_MODEL.to_string()).is_ok());
    }
}
