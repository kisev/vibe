use super::{decode_event_reader, ServerEvent};
use bytes::Bytes;
use futures_util::{stream, StreamExt};
use tokio_util::io::StreamReader;

const EVENTS: &str = concat!(
    "{\"type\":\"progress\",\"progress\":25}\n",
    "{\"type\":\"segment\",\"start\":0.0,\"end\":1.5,\"text\":\"hello\",\"speaker\":null}\n",
    "{\"type\":\"result\",\"text\":\"hello\"}\n",
);

#[tokio::test]
async fn decodes_events_across_arbitrary_chunk_boundaries() {
    for chunk_size in 1..EVENTS.len() {
        let chunks = EVENTS
            .as_bytes()
            .chunks(chunk_size)
            .map(|chunk| Ok::<_, std::io::Error>(Bytes::copy_from_slice(chunk)))
            .collect::<Vec<_>>();
        let events = decode_event_reader(StreamReader::new(stream::iter(chunks)))
            .collect::<Vec<_>>()
            .await;

        assert_eq!(events.len(), 3, "chunk size {chunk_size}");
        assert!(matches!(events[0], Ok(ServerEvent::Progress { progress: 25 })));
        assert!(matches!(events[1], Ok(ServerEvent::Segment { ref text, .. }) if text == "hello"));
        assert!(matches!(events[2], Ok(ServerEvent::Result { ref text, .. }) if text == "hello"));
    }
}

#[tokio::test]
async fn reports_invalid_json_instead_of_dropping_it() {
    let chunks = stream::iter([Ok::<_, std::io::Error>(Bytes::from_static(b"not json\n"))]);
    let events = decode_event_reader(StreamReader::new(chunks)).collect::<Vec<_>>().await;

    assert_eq!(events.len(), 1);
    assert!(events[0].is_err());
}

#[tokio::test]
async fn segment_events_carry_the_chunk_speaker_set_when_there_is_one() {
    let lines = concat!(
        "{\"type\":\"segment\",\"start\":0.0,\"end\":1.0,\"text\":\"a\",\"speaker\":1,\"speakers\":[1]}\n",
        "{\"type\":\"segment\",\"start\":1.0,\"end\":2.0,\"text\":\"b\",\"speaker\":1,\"speakers\":[1,2]}\n",
        "{\"type\":\"segment\",\"start\":2.0,\"end\":3.0,\"text\":\"c\",\"speaker\":0}\n",
    );
    let chunks = stream::iter([Ok::<_, std::io::Error>(Bytes::from_static(lines.as_bytes()))]);
    let events = decode_event_reader(StreamReader::new(chunks)).collect::<Vec<_>>().await;

    let sets: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            Ok(ServerEvent::Segment { speakers, .. }) => Some(speakers.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(sets, vec![Some(vec![1]), Some(vec![1, 2]), None]);
}

#[tokio::test]
async fn accepts_result_lines_larger_than_the_default_codec_limit() {
    let text = "a".repeat(16 * 1024);
    let line = format!("{{\"type\":\"result\",\"text\":\"{text}\"}}\n");
    let chunks = stream::iter([Ok::<_, std::io::Error>(Bytes::from(line))]);
    let events = decode_event_reader(StreamReader::new(chunks)).collect::<Vec<_>>().await;

    assert!(matches!(events.as_slice(), [Ok(ServerEvent::Result { text: result, .. })] if result == &text));
}

#[tokio::test]
async fn result_events_carry_string_keyed_speaker_maps() {
    // The server serializes a map of speaker ids as a JSON object; its keys are
    // strings ("1"), which is exactly what failed to parse as u16 before.
    let line = concat!(
        "{\"type\":\"result\",\"text\":\"hello\",",
        "\"speaker_embeddings\":{\"1\":[0.5,-0.25],\"2\":[0.0,1.0]},",
        "\"speaker_excerpts\":{\"1\":\"C:\\\\tmp\\\\excerpt-1.wav\"}}\n",
    );
    let chunks = stream::iter([Ok::<_, std::io::Error>(Bytes::from(line))]);
    let events = decode_event_reader(StreamReader::new(chunks)).collect::<Vec<_>>().await;

    match events.as_slice() {
        [Ok(ServerEvent::Result {
            speaker_embeddings,
            speaker_excerpts,
            ..
        })] => {
            let embeddings = speaker_embeddings.as_ref().expect("embeddings");
            assert_eq!(embeddings.get("1"), Some(&vec![0.5, -0.25]));
            assert_eq!(embeddings.get("2"), Some(&vec![0.0, 1.0]));
            assert_eq!(
                speaker_excerpts.as_ref().expect("excerpts").get("1").map(String::as_str),
                Some(r"C:\tmp\excerpt-1.wav")
            );
        }
        other => panic!("unexpected events: {other:?}"),
    }
}

#[test]
fn stderr_tail_keeps_the_newest_output() {
    let mut tail = super::StderrTail::default();
    for index in 0..2000 {
        tail.push(&format!("line {index}\n"));
    }
    let snapshot = tail.snapshot();

    assert!(snapshot.len() <= super::StderrTail::LIMIT);
    // The crash message is the last thing a dying child writes, so that is the
    // end that has to survive the cap.
    assert!(snapshot.ends_with("line 1999"), "{snapshot}");
    assert!(!snapshot.contains("line 0\n"), "{snapshot}");
}

#[test]
fn stderr_tail_reports_a_read_failure_instead_of_looking_empty() {
    let mut tail = super::StderrTail::default();
    tail.finish(Some("stream did not contain valid UTF-8".to_string()));

    assert!(tail.is_finished());
    assert!(tail.snapshot().contains("stream did not contain valid UTF-8"));
}
