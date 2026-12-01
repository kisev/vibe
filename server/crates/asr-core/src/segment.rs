use crate::Tokenizer;

/// One decoded token: its id, the frame it starts at, and for TDT heads the
/// frames it spans.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Token {
    pub id: u32,
    pub frame: usize,
    pub duration_frames: usize,
}

/// A decoded range: its text and tokens.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Transcription {
    pub text: String,
    pub tokens: Vec<Token>,
}

/// Samples one decoder frame spans: 80 ms at 16 kHz, the encoder's output stride.
pub const FRAME_SAMPLES: usize = 1280;

/// One sentence of a transcribed range: its text and the frames it spans,
/// counted from the range's first sample. The host converts frames to time.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sentence {
    pub text: String,
    pub start_frame: usize,
    /// Exclusive: the frame after the sentence's last one.
    pub end_frame: usize,
}

/// The sentences of a range, with their frame spans. `durations` says
/// whether the tokens carry TDT durations; an RNN-T token spans one frame.
pub fn sentences(tokens: Vec<Token>, tokenizer: &Tokenizer, durations: bool) -> Vec<Sentence> {
    split_sentences(tokens, tokenizer)
        .into_iter()
        .filter_map(|sentence| {
            let last = sentence.tokens.last()?;
            let end_frame = last.frame + if durations { last.duration_frames.max(1) } else { 1 };
            let start_frame = sentence.tokens.first()?.frame;
            Some(Sentence {
                text: sentence.text.trim().to_owned(),
                start_frame,
                end_frame,
            })
        })
        .filter(|sentence| !sentence.text.is_empty())
        .collect()
}

pub fn split_sentences(tokens: Vec<Token>, tokenizer: &Tokenizer) -> Vec<Transcription> {
    split_with(tokens, |slice| {
        let ids = slice.iter().map(|token| token.id).collect::<Vec<_>>();
        tokenizer.decode_clean(&ids)
    })
}

fn split_with(tokens: Vec<Token>, decode: impl Fn(&[Token]) -> String) -> Vec<Transcription> {
    let mut segments = Vec::new();
    let mut start = 0;
    for end in 1..=tokens.len() {
        let text = decode(&tokens[start..end]);
        if ends_sentence(&text) {
            segments.push(Transcription {
                text,
                tokens: tokens[start..end].to_vec(),
            });
            start = end;
        }
    }
    if start < tokens.len() {
        let text = decode(&tokens[start..]);
        if !text.is_empty() {
            segments.push(Transcription {
                text,
                tokens: tokens[start..].to_vec(),
            });
        }
    }
    segments
}

fn ends_sentence(text: &str) -> bool {
    matches!(text.trim_end().chars().last(), Some('.' | '?' | '!' | '。' | '？' | '！'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_on_sentence_punctuation_and_preserves_timestamps() {
        let tokens = (0..5)
            .map(|index| Token {
                id: index as u32,
                frame: index * 10,
                duration_frames: 1,
            })
            .collect();
        let pieces = ["Hello", " world.", "How", " are", " you?"];
        let result = split_with(tokens, |slice| slice.iter().map(|token| pieces[token.id as usize]).collect());

        assert_eq!(result.len(), 2);
        assert_eq!(result[0].text, "Hello world.");
        assert_eq!(result[0].tokens.first().unwrap().frame, 0);
        assert_eq!(result[0].tokens.last().unwrap().frame, 10);
        assert_eq!(result[1].text, "How are you?");
        assert_eq!(result[1].tokens.first().unwrap().frame, 20);
        assert_eq!(result[1].tokens.last().unwrap().frame, 40);
    }

    #[test]
    fn keeps_unpunctuated_remainder() {
        let tokens = vec![
            Token {
                id: 0,
                frame: 4,
                duration_frames: 1,
            },
            Token {
                id: 1,
                frame: 8,
                duration_frames: 1,
            },
        ];
        let pieces = ["still", " talking"];
        let result = split_with(tokens, |slice| slice.iter().map(|token| pieces[token.id as usize]).collect());

        assert_eq!(result.len(), 1);
        assert_eq!(result[0].text, "still talking");
    }
}
