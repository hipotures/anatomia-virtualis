use super::*;
use axum::{body::Body, http::Request};
use http_body_util::BodyExt;
use tower::ServiceExt;

fn image(red: u8) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, 2, 1);
    encoder.set_color(png::ColorType::Rgb);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&[0, 0, 0, red, 0, 0]).unwrap();
    writer.finish().unwrap();
    bytes
}

#[test]
fn rejects_empty_and_truncated_frames() {
    assert!(verify_png(&image(0)).is_err());
    let mut bytes = image(255);
    assert_eq!(verify_png(&bytes).ok(), Some([2, 1]));
    bytes.truncate(bytes.len() - 8);
    assert!(verify_png(&bytes).is_err());
}

async fn send(app: &Router, req: Request<Body>, status: StatusCode) -> Value {
    let response = app.clone().oneshot(req).await.unwrap();
    let actual = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(actual, status, "{}", String::from_utf8_lossy(&bytes));
    serde_json::from_slice(&bytes).unwrap()
}

const ENDPOINT: &str = "/api/v1/demo-runs";

fn create_request() -> Request<Body> {
    let body = json!({
        "pack":"red-thread", "revision":1, "edition":"quick", "lang":"pl",
        "platform":"mobile", "presentationMode":"text-voice", "mountedLods":{"skeletal":"lod1"},
        "browser":"Chrome", "renderer":"fixture"
    });
    Request::post(ENDPOINT)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn upload_request(run: &Value, id: &str, red: u8) -> Request<Body> {
    let metadata = json!({
        "id":id, "startMs":1500, "endMs":5555.7, "subtitle":"Cue </script> --> detail",
        "source":"canvas","size":[2,1],"captionRect":[0,0,1,1],"framing":{},"quality":{}
    });
    let mut body = Vec::new();
    for (name, mime, bytes) in [
        (
            "shot",
            "application/json",
            serde_json::to_vec(&metadata).unwrap(),
        ),
        ("clean", "image/png", image(red)),
        ("captioned", "image/png", image(88)),
    ] {
        write!(body,"--test\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"../ignored\"\r\nContent-Type: {mime}\r\n\r\n").unwrap();
        body.extend(bytes);
        body.extend(b"\r\n");
    }
    body.extend(b"--test--\r\n");
    Request::post(format!(
        "{ENDPOINT}/{}/shots/{id}",
        run["id"].as_str().unwrap()
    ))
    .header("authorization", bearer(run))
    .header("content-type", "multipart/form-data; boundary=test")
    .body(Body::from(body))
    .unwrap()
}

fn bearer(run: &Value) -> String {
    format!("Bearer {}", run["token"].as_str().unwrap())
}

fn finish_request(run: &Value, status: &str) -> Request<Body> {
    let body = json!({"status":status,"errors":{"wrist":"network"},
        "missingCues":{"wrist":{"startMs":6000,"endMs":8000,"subtitle":"Second cue"}}});
    Request::post(format!("{ENDPOINT}/{}/finish", run["id"].as_str().unwrap()))
        .header("authorization", bearer(run))
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

#[tokio::test]
async fn run_storage_is_private_atomic_and_retryable() {
    let root = tempfile::tempdir().unwrap();
    let web = root.path().join("web");
    fs::create_dir_all(web.join("assets/scenarios")).unwrap();
    let pack =
        json!({"pack":"red-thread","revision":1,"editions":{"quick":{"order":["hall","wrist"]}}});
    fs::write(
        web.join("assets/scenarios/red-thread.json"),
        pack.to_string(),
    )
    .unwrap();
    let mut state = AppState::from_manifest(
        web,
        root.path().join("baked"),
        Some(crate::tests::synthetic_manifest()),
    )
    .unwrap();
    let logs = root.path().join("captures");
    state.demo = Some(Arc::new(Store::new(logs.clone())));
    let app = crate::build_router(state).await.unwrap();
    let (a, b) = tokio::join!(
        send(&app, create_request(), StatusCode::CREATED),
        send(&app, create_request(), StatusCode::CREATED)
    );
    assert_ne!(a["id"], b["id"]);
    let dir = logs.join(a["id"].as_str().unwrap());
    let wrong = json!({"id":a["id"],"token":b["token"]});
    send(
        &app,
        upload_request(&wrong, "hall", 42),
        StatusCode::FORBIDDEN,
    )
    .await;
    send(
        &app,
        upload_request(&a, "other", 42),
        StatusCode::UNPROCESSABLE_ENTITY,
    )
    .await;
    send(
        &app,
        upload_request(&a, "hall", 0),
        StatusCode::UNPROCESSABLE_ENTITY,
    )
    .await;
    assert!(!dir.join("01-hall").exists());
    let (first, retry) = tokio::join!(
        send(&app, upload_request(&a, "hall", 42), StatusCode::OK),
        send(&app, upload_request(&a, "hall", 42), StatusCode::OK)
    );
    assert_eq!(first, retry);
    assert_eq!(first["saved"], 1);
    send(&app, upload_request(&a, "hall", 16), StatusCode::CONFLICT).await;
    assert_eq!(fs::read(dir.join("01-hall/clean.png")).unwrap(), image(42));
    assert!(dir.join("01-hall/captioned.png").exists());
    assert!(dir.join("01-hall/shot.json").exists());
    let partial = send(&app, finish_request(&a, "complete"), StatusCode::OK).await;
    assert_eq!(partial["missing"], json!(["wrist"]));
    assert_eq!(partial["status"], "incomplete");
    let vtt = fs::read_to_string(dir.join("captions.pl.vtt")).unwrap();
    assert!(vtt.contains("00:00:01.500 --> 00:00:05.556"));
    assert!(vtt.contains("Second cue"));
    let sheet = fs::read_to_string(dir.join("contact-sheet.html")).unwrap();
    assert!(!sheet.contains("Cue </script>"));
    assert!(!sheet.contains(a["token"].as_str().unwrap()));
    send(&app, upload_request(&a, "wrist", 5), StatusCode::OK).await;
    let done = send(&app, finish_request(&a, "complete"), StatusCode::OK).await;
    assert_eq!(done["status"], "complete");
    assert_eq!(done["saved"], 2);
    let manifest: Value = serde_json::from_slice(&fs::read(dir.join("run.json")).unwrap()).unwrap();
    assert_eq!(manifest["presentationMode"], "text-voice");
    assert_eq!(manifest["errors"], json!({}));
    assert_eq!(manifest["shots"][0]["sha256"]["clean"], digest(&image(42)));
    send(&app, finish_request(&a, "cancelled"), StatusCode::CONFLICT).await;
    let stopped = send(&app, finish_request(&b, "cancelled"), StatusCode::OK).await;
    assert_eq!(stopped["status"], "incomplete");
    assert_eq!(stopped["saved"], 0);
}
