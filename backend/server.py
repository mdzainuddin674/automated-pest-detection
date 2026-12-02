import json
import asyncio
import io
import csv
import logging
import math
import os
import time
import shutil
import smtplib
import ssl
import subprocess
import tempfile
import cv2
import numpy as np
import torch
import imageio_ffmpeg
from dataclasses import dataclass
from contextlib import asynccontextmanager
from email.message import EmailMessage
from email.utils import formatdate
from typing import List

from fastapi import FastAPI, WebSocket, WebSocketDisconnect, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response, JSONResponse, FileResponse
from fastapi.staticfiles import StaticFiles
import paho.mqtt.client as mqtt
import supervision as sv
from ultralytics import YOLO
from dotenv import load_dotenv

from .database import (
    init_db,
    allocate_track_id,
    TrackIdExhaustedError,
    insert_detection,
    fetch_recent_detections,
    fetch_detection_history,
    delete_detection_history,
    archive_and_clear_detections,
    fetch_stats,
)

load_dotenv()
logger = logging.getLogger(__name__)

WEIGHTS_PATH = os.path.join("runs", "detect", "pest_run_optimized", "weights", "best.pt")
model = None
device = "cuda:0" if torch.cuda.is_available() else "cpu"

MQTT_BROKER = "broker.hivemq.com"
MQTT_PORT = 1883
MQTT_TOPIC = "agritech/pest/alerts"

OUTPUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static_outputs")
os.makedirs(OUTPUT_DIR, exist_ok=True)

# High-visibility styling configurations
COLOR_PALETTE = sv.ColorPalette.DEFAULT
box_annotator = sv.BoxAnnotator(
    color=COLOR_PALETTE,
    thickness=4
)
label_annotator = sv.LabelAnnotator(
    color=COLOR_PALETTE,
    text_scale=0.75,
    text_thickness=2,
    text_padding=8,
    text_position=sv.Position.TOP_LEFT
)


@dataclass(frozen=True)
class EmailSettings:
    host: str
    port: int
    username: str
    password: str
    sender: str
    recipient: str
    use_ssl: bool


class ConnectionManager:
    def __init__(self):
        self.active_connections: List[WebSocket] = []

    async def connect(self, websocket: WebSocket):
        await websocket.accept()
        self.active_connections.append(websocket)

    def disconnect(self, websocket: WebSocket):
        if websocket in self.active_connections:
            self.active_connections.remove(websocket)

    async def broadcast(self, message: dict):
        for connection in self.active_connections:
            try:
                await connection.send_json(message)
            except Exception:
                pass

manager = ConnectionManager()
loop = None
email_settings: EmailSettings | None = None
email_queue: asyncio.Queue[dict] | None = None
email_worker_task: asyncio.Task | None = None
email_alert_status = {
    "sent_count": 0,
    "last_sent_at": None,
    "last_error": None,
}


def get_email_settings() -> EmailSettings | None:
    host = os.getenv("SMTP_HOST")
    username = os.getenv("SMTP_USER")
    password = os.getenv("SMTP_PASSWORD")
    recipient = os.getenv("ALERT_EMAIL_TO")
    if not host or not username or not password or not recipient:
        missing = [
            name for name, value in (
                ("SMTP_HOST", host),
                ("SMTP_USER", username),
                ("SMTP_PASSWORD", password),
                ("ALERT_EMAIL_TO", recipient),
            )
            if not value
        ]
        logger.warning("Email alerts are disabled; missing configuration: %s", ", ".join(missing))
        return None

    try:
        port = int(os.getenv("SMTP_PORT", "587"))
    except ValueError as exc:
        raise ValueError("SMTP_PORT must be a valid integer.") from exc

    if not 1 <= port <= 65535:
        raise ValueError("SMTP_PORT must be between 1 and 65535.")

    return EmailSettings(
        host=host,
        port=port,
        username=username,
        password=password,
        sender=os.getenv("SMTP_FROM") or username,
        recipient=recipient,
        use_ssl=os.getenv("SMTP_USE_SSL", "false").lower() in {"1", "true", "yes"},
    )


def send_detection_email_sync(data: dict, settings: EmailSettings) -> None:
    pest_type = str(data.get("pest_type", "unknown")).replace("\r", " ").replace("\n", " ")
    confidence = data.get("confidence")
    confidence_text = f"{float(confidence) * 100:.1f}%" if confidence is not None else "Unknown"
    timestamp = data.get("timestamp")
    detected_at = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(timestamp)) if timestamp else "Unknown"

    message = EmailMessage()
    message["Subject"] = f"Agrivision pest alert: {pest_type}"
    message["From"] = settings.sender
    message["To"] = settings.recipient
    message["Date"] = formatdate(localtime=True)
    message.set_content(
        "A pest was detected by Agrivision.\n\n"
        f"Species: {pest_type}\n"
        f"Track ID: {data.get('track_id', 'Unknown')}\n"
        f"Confidence: {confidence_text}\n"
        f"Sensor: {data.get('sensor_id', 'Unknown')}\n"
        f"Detected at: {detected_at}\n"
    )

    smtp_class = smtplib.SMTP_SSL if settings.use_ssl else smtplib.SMTP
    with smtp_class(
        settings.host,
        settings.port,
        timeout=15,
        **({"context": ssl.create_default_context()} if settings.use_ssl else {}),
    ) as smtp:
        if not settings.use_ssl:
            smtp.starttls(context=ssl.create_default_context())
        smtp.login(settings.username, settings.password)
        smtp.send_message(message)


def send_test_email_sync(settings: EmailSettings) -> None:
    message = EmailMessage()
    message["Subject"] = "Agrivision email alert test"
    message["From"] = settings.sender
    message["To"] = settings.recipient
    message["Date"] = formatdate(localtime=True)
    message.set_content(
        "This is a test email from Agrivision. "
        "If you received it, email alert delivery is working."
    )

    smtp_class = smtplib.SMTP_SSL if settings.use_ssl else smtplib.SMTP
    with smtp_class(
        settings.host,
        settings.port,
        timeout=15,
        **({"context": ssl.create_default_context()} if settings.use_ssl else {}),
    ) as smtp:
        if not settings.use_ssl:
            smtp.starttls(context=ssl.create_default_context())
        smtp.login(settings.username, settings.password)
        smtp.send_message(message)


async def send_detection_email(data: dict) -> None:
    if email_settings is None:
        return
    try:
        await asyncio.to_thread(send_detection_email_sync, data, email_settings)
        email_alert_status["sent_count"] += 1
        email_alert_status["last_sent_at"] = time.time()
        email_alert_status["last_error"] = None
    except (OSError, smtplib.SMTPException, TypeError, ValueError):
        email_alert_status["last_error"] = "Could not send alert email; check backend logs."
        logger.exception("Could not send pest alert email.")


async def email_worker() -> None:
    if email_queue is None:
        return
    while True:
        data = await email_queue.get()
        try:
            await send_detection_email(data)
        finally:
            email_queue.task_done()

def on_message(client, userdata, message):
    try:
        payload = json.loads(message.payload.decode())
        if loop and loop.is_running():
            asyncio.run_coroutine_threadsafe(handle_incoming_detection(payload), loop)
    except Exception as e:
        print(f"[MQTT INGEST ERROR] {e}")

async def handle_incoming_detection(data: dict):
    damage_percent = data.get("damage_percent")
    if damage_percent is not None:
        try:
            damage_percent = float(damage_percent)
        except (TypeError, ValueError):
            logger.warning("Ignoring invalid crop damage percentage in detection payload.")
            damage_percent = None

        if damage_percent is not None and (
            not math.isfinite(damage_percent) or not 0 <= damage_percent <= 100
        ):
            logger.warning("Ignoring out-of-range crop damage percentage in detection payload.")
            damage_percent = None

    detection = {**data, "damage_percent": damage_percent}
    await insert_detection(
        track_id=detection.get("track_id", 0),
        pest_type=detection.get("pest_type", "unknown"),
        confidence=detection.get("confidence", 0.0),
        sensor_id=detection.get("sensor_id", "cam_node_01"),
        timestamp=detection.get("timestamp", 0.0),
        damage_percent=damage_percent,
    )
    await manager.broadcast(detection)
    if email_queue is not None:
        email_queue.put_nowait(detection)

@asynccontextmanager
async def lifespan(app: FastAPI):
    global loop, model, email_settings, email_queue, email_worker_task
    loop = asyncio.get_running_loop()
    await init_db()

    try:
        email_settings = get_email_settings()
    except ValueError as exc:
        logger.error("Email alerts are disabled: %s", exc)
        email_settings = None

    if os.path.exists(WEIGHTS_PATH):
        print(f"[INIT] Loading YOLO model on {device}: {WEIGHTS_PATH}")
        model = YOLO(WEIGHTS_PATH)
    else:
        print(f"[WARN] Custom weights not found, using base model.")
        model = YOLO("yolo26n.pt")

    if email_settings is not None:
        email_queue = asyncio.Queue()
        email_worker_task = asyncio.create_task(email_worker())

    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
    client.on_message = on_message
    try:
        client.connect(MQTT_BROKER, MQTT_PORT, 60)
        client.subscribe(MQTT_TOPIC)
        client.loop_start()
        print(f"[FASTAPI LIFESPAN] Subscribed to MQTT topic: {MQTT_TOPIC}")
    except Exception as e:
        print(f"[FASTAPI MQTT WARN] Broker connect failed: {e}")

    yield

    if email_queue is not None and email_worker_task is not None:
        await email_queue.join()
        email_worker_task.cancel()
        await asyncio.gather(email_worker_task, return_exceptions=True)
        email_queue = None
        email_worker_task = None
    client.loop_stop()
    client.disconnect()

app = FastAPI(title="Pest Detection Telemetry Hub", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Detections-Count"],
)

app.mount("/outputs", StaticFiles(directory=OUTPUT_DIR), name="outputs")

@app.get("/api/health")
async def health_check():
    return {
        "status": "healthy",
        "service": "pest-telemetry-backend",
        "device": device,
        "email_alerts_configured": email_settings is not None,
        "email_alerts": email_alert_status.copy(),
    }


@app.post("/api/alerts/test-email")
async def send_test_alert_email():
    if email_settings is None:
        raise HTTPException(status_code=503, detail="Email alerts are not configured.")

    try:
        await asyncio.to_thread(send_test_email_sync, email_settings)
    except (OSError, smtplib.SMTPException, ValueError) as exc:
        email_alert_status["last_error"] = "Test email failed; check backend logs."
        logger.exception("Could not send test alert email.")
        detail = str(exc) or type(exc).__name__
        raise HTTPException(
            status_code=502,
            detail=f"Test email failed ({type(exc).__name__}): {detail}",
        ) from exc

    email_alert_status["last_error"] = None
    email_alert_status["last_sent_at"] = time.time()
    return {"status": "sent", "recipient": email_settings.recipient}

@app.get("/api/detections")
async def get_detections(limit: int = 50):
    return await fetch_recent_detections(limit)


@app.get("/api/detections/history")
async def get_detection_history(limit: int = 100):
    return await fetch_detection_history(limit)

@app.delete("/api/detections/history")
async def delete_detection_history_records(history_ids: List[int]):
    deleted_count = await delete_detection_history(history_ids)
    return {"status": "deleted", "deleted_count": deleted_count}


@app.post("/api/detections/archive-and-clear")
async def archive_and_clear_detection_data():
    archived_count = await archive_and_clear_detections()
    return {"status": "archived_and_cleared", "archived_count": archived_count}


@app.get("/api/stats")
async def get_stats():
    return await fetch_stats()

@app.get("/api/export/csv")
async def export_detections_csv():
    records = await fetch_recent_detections(limit=None)
    output = io.StringIO()
    writer = csv.DictWriter(
        output,
        fieldnames=["id", "track_id", "pest_type", "confidence", "sensor_id", "timestamp"]
    )
    writer.writeheader()
    for row in records:
        writer.writerow(row)
    
    return Response(
        content=output.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=live_telemetry_log.csv"}
    )


@app.get("/api/export/history.csv")
async def export_detection_history_csv():
    records = await fetch_detection_history(limit=None)
    output = io.StringIO()
    fieldnames = [
        "history_id", "original_detection_id", "track_id", "pest_type",
        "confidence", "sensor_id", "timestamp", "archived_at",
    ]
    writer = csv.DictWriter(output, fieldnames=fieldnames)
    writer.writeheader()
    writer.writerows(records)

    return Response(
        content=output.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=detection_history.csv"}
    )


@app.post("/api/analyze/image")
async def analyze_image(file: UploadFile = File(...)):
    contents = await file.read()
    nparr = np.frombuffer(contents, np.uint8)
    frame = cv2.imdecode(nparr, cv2.IMREAD_COLOR)

    if frame is None:
        return JSONResponse(status_code=400, content={"error": "Invalid image format"})

    results = model(frame, device=device, conf=0.25, verbose=False)[0]
    detections = sv.Detections.from_ultralytics(results)

    found_pests = []
    if len(detections) > 0:
        for class_id, conf, box in zip(detections.class_id, detections.confidence, detections.xyxy):
            name = model.names[class_id]
            found_pests.append({
                "species": name,
                "confidence": round(float(conf), 3),
                "box": [round(float(coord), 1) for coord in box]
            })
            try:
                track_id = await allocate_track_id()
            except TrackIdExhaustedError as exc:
                raise HTTPException(status_code=409, detail=str(exc)) from exc
            payload = {
                "track_id": track_id,
                "pest_type": name,
                "confidence": round(float(conf), 3),
                "sensor_id": "dashboard_upload",
                "timestamp": time.time()
            }
            await handle_incoming_detection(payload)

    labels = [f"{p['species']} ({p['confidence']:.2f})" for p in found_pests]
    
    annotated = box_annotator.annotate(scene=frame.copy(), detections=detections)
    if labels:
        annotated = label_annotator.annotate(scene=annotated, detections=detections, labels=labels)

    _, encoded_img = cv2.imencode(".jpg", annotated)
    
    return Response(
        content=encoded_img.tobytes(),
        media_type="image/jpeg",
        headers={"X-Detections-Count": str(len(found_pests))}
    )


VIDEO_TRACK_REASSOCIATION_SECONDS = 5
VIDEO_TRACK_REASSOCIATION_IOU_THRESHOLD = 0.3


def _box_iou(box_a: np.ndarray, box_b: np.ndarray) -> float:
    left = max(float(box_a[0]), float(box_b[0]))
    top = max(float(box_a[1]), float(box_b[1]))
    right = min(float(box_a[2]), float(box_b[2]))
    bottom = min(float(box_a[3]), float(box_b[3]))
    intersection = max(0.0, right - left) * max(0.0, bottom - top)

    area_a = max(0.0, float(box_a[2] - box_a[0])) * max(0.0, float(box_a[3] - box_a[1]))
    area_b = max(0.0, float(box_b[2] - box_b[0])) * max(0.0, float(box_b[3] - box_b[1]))
    union = area_a + area_b - intersection
    return intersection / union if union > 0 else 0.0


def _find_reassociated_track_id(
    class_id: int,
    box: np.ndarray,
    frame_index: int,
    track_states: dict[int, tuple[int, np.ndarray, int]],
    visible_track_ids: set[int],
    max_gap_frames: int,
) -> int | None:
    best_track_id = None
    best_iou = VIDEO_TRACK_REASSOCIATION_IOU_THRESHOLD

    for track_id, (previous_class_id, previous_box, last_seen_frame) in track_states.items():
        if (
            track_id in visible_track_ids
            or previous_class_id != class_id
            or frame_index - last_seen_frame > max_gap_frames
        ):
            continue

        overlap = _box_iou(box, previous_box)
        if overlap >= VIDEO_TRACK_REASSOCIATION_IOU_THRESHOLD and overlap > best_iou:
            best_track_id = track_id
            best_iou = overlap

    return best_track_id


@app.post("/api/analyze/video")
async def analyze_video(file: UploadFile = File(...)):
    temp_in = tempfile.NamedTemporaryFile(delete=False, suffix=".mp4")
    shutil.copyfileobj(file.file, temp_in)
    temp_in.close()

    ts = int(time.time())
    output_filename = f"processed_{ts}.mp4"
    output_path = os.path.join(OUTPUT_DIR, output_filename)
    raw_output = tempfile.NamedTemporaryFile(delete=False, suffix=".mp4", dir=OUTPUT_DIR)
    raw_output_path = raw_output.name
    raw_output.close()

    cap = cv2.VideoCapture(temp_in.name)
    if not cap.isOpened():
        cap.release()
        os.remove(temp_in.name)
        os.remove(raw_output_path)
        raise HTTPException(status_code=400, detail="Uploaded file could not be opened as a video.")

    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0

    if width <= 0 or height <= 0:
        cap.release()
        os.remove(temp_in.name)
        os.remove(raw_output_path)
        raise HTTPException(status_code=400, detail="Uploaded video has invalid dimensions.")

    out = cv2.VideoWriter(
        raw_output_path,
        cv2.VideoWriter_fourcc(*"mp4v"),
        fps,
        (width, height)
    )
    if not out.isOpened():
        cap.release()
        out.release()
        os.remove(temp_in.name)
        os.remove(raw_output_path)
        raise HTTPException(status_code=500, detail="Could not create the intermediate video.")

    tracker = sv.ByteTrack(
        track_activation_threshold=0.20,
        lost_track_buffer=VIDEO_TRACK_REASSOCIATION_SECONDS * 30,
        frame_rate=fps,
    )

    tracked_ids = set()
    detected_species = set()
    tracker_id_map: dict[int, int] = {}
    track_states: dict[int, tuple[int, np.ndarray, int]] = {}
    frame_index = 0
    max_gap_frames = max(1, int(round(fps * VIDEO_TRACK_REASSOCIATION_SECONDS)))

    try:
        try:
            while cap.isOpened():
                ret, frame = cap.read()
                if not ret:
                    break
                frame_index += 1

                results = model(frame, device=device, conf=0.18, verbose=False)[0]
                detections = sv.Detections.from_ultralytics(results)
                detections = tracker.update_with_detections(detections)

                labels = []
                if detections.tracker_id is not None and len(detections.tracker_id) > 0:
                    visible_track_ids = set()
                    expired_track_ids = [
                        track_id
                        for track_id, (_, _, last_seen_frame) in track_states.items()
                        if frame_index - last_seen_frame > max_gap_frames
                    ]
                    for track_id in expired_track_ids:
                        del track_states[track_id]

                    for class_id, tracker_id, conf, box in zip(
                        detections.class_id,
                        detections.tracker_id,
                        detections.confidence,
                        detections.xyxy,
                    ):
                        tracker_id = int(tracker_id)
                        class_id = int(class_id)
                        stable_track_id = tracker_id_map.get(tracker_id)
                        if stable_track_id is None:
                            stable_track_id = _find_reassociated_track_id(
                                class_id,
                                box,
                                frame_index,
                                track_states,
                                visible_track_ids,
                                max_gap_frames,
                            )
                            if stable_track_id is None:
                                try:
                                    stable_track_id = await allocate_track_id()
                                except TrackIdExhaustedError as exc:
                                    raise HTTPException(status_code=409, detail=str(exc)) from exc
                            tracker_id_map[tracker_id] = stable_track_id

                        visible_track_ids.add(stable_track_id)
                        track_states[stable_track_id] = (
                            class_id,
                            np.asarray(box, dtype=np.float32),
                            frame_index,
                        )
                        class_name = model.names[class_id]
                        labels.append(f"#{stable_track_id} {class_name.upper()} | {conf:.2f}")
                        detected_species.add(class_name)

                        if stable_track_id not in tracked_ids:
                            tracked_ids.add(stable_track_id)
                            payload = {
                                "track_id": stable_track_id,
                                "pest_type": class_name,
                                "confidence": round(float(conf), 3),
                                "sensor_id": "video_console_run",
                                "timestamp": time.time()
                            }
                            await handle_incoming_detection(payload)

                annotated = box_annotator.annotate(scene=frame.copy(), detections=detections)
                if labels:
                    annotated = label_annotator.annotate(scene=annotated, detections=detections, labels=labels)
                out.write(annotated)
        finally:
            cap.release()
            out.release()
            if os.path.exists(temp_in.name):
                os.remove(temp_in.name)

        subprocess.run(
            [
                imageio_ffmpeg.get_ffmpeg_exe(),
                "-y",
                "-i", raw_output_path,
                "-c:v", "libx264",
                "-preset", "veryfast",
                "-crf", "23",
                "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2",
                "-pix_fmt", "yuv420p",
                "-movflags", "+faststart",
                "-an",
                output_path,
            ],
            check=True,
            capture_output=True,
            text=True,
        )
    except subprocess.CalledProcessError as exc:
        if os.path.exists(output_path):
            os.remove(output_path)
        error = exc.stderr.strip().splitlines()
        detail = error[-1] if error else "Unknown FFmpeg error."
        raise HTTPException(status_code=500, detail=f"Browser-compatible video encoding failed: {detail}") from exc
    finally:
        if os.path.exists(raw_output_path):
            os.remove(raw_output_path)

    return {
        "status": "success",
        "video_url": f"/outputs/{output_filename}?t={ts}",
        "unique_pests": len(tracked_ids),
        "species_found": list(detected_species)
    }

@app.websocket("/ws/telemetry")
async def websocket_telemetry(websocket: WebSocket):
    await manager.connect(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(websocket)
