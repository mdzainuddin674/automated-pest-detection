import aiosqlite
import os
import time

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "pest_surveillance.db")
TRACK_ID_MIN = 1000
TRACK_ID_MAX = 9999


class TrackIdExhaustedError(Exception):
    pass


async def init_db():
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute("""
            CREATE TABLE IF NOT EXISTS detections (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                track_id INTEGER NOT NULL,
                pest_type TEXT NOT NULL,
                confidence REAL NOT NULL,
                damage_percent REAL,
                sensor_id TEXT NOT NULL,
                timestamp REAL NOT NULL
            )
        """)
        await db.execute("""
            CREATE TABLE IF NOT EXISTS detection_history (
                history_id INTEGER PRIMARY KEY AUTOINCREMENT,
                original_detection_id INTEGER NOT NULL,
                track_id INTEGER NOT NULL,
                pest_type TEXT NOT NULL,
                confidence REAL NOT NULL,
                damage_percent REAL,
                sensor_id TEXT NOT NULL,
                timestamp REAL NOT NULL,
                archived_at REAL NOT NULL
            )
        """)
        await db.execute("""
            CREATE TABLE IF NOT EXISTS track_id_registry (
                track_id INTEGER PRIMARY KEY,
                allocated_at REAL NOT NULL
            )
        """)
        await db.execute("""
            CREATE TABLE IF NOT EXISTS track_id_sequence (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                next_id INTEGER NOT NULL
            )
        """)
        await db.execute(
            "INSERT OR IGNORE INTO track_id_sequence (id, next_id) VALUES (1, ?)",
            (TRACK_ID_MIN,),
        )
        reserved_at = time.time()
        await db.execute("""
            INSERT OR IGNORE INTO track_id_registry (track_id, allocated_at)
            SELECT track_id, ?
            FROM detections
            WHERE track_id BETWEEN ? AND ?
        """, (reserved_at, TRACK_ID_MIN, TRACK_ID_MAX))
        await db.execute("""
            INSERT OR IGNORE INTO track_id_registry (track_id, allocated_at)
            SELECT track_id, ?
            FROM detection_history
            WHERE track_id BETWEEN ? AND ?
        """, (reserved_at, TRACK_ID_MIN, TRACK_ID_MAX))
        async with db.execute("PRAGMA table_info(detections)") as cursor:
            columns = {row[1] for row in await cursor.fetchall()}
        if "damage_percent" not in columns:
            await db.execute("ALTER TABLE detections ADD COLUMN damage_percent REAL")
        await db.commit()


async def allocate_track_id() -> int:
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute("BEGIN IMMEDIATE")
        async with db.execute(
            "SELECT next_id FROM track_id_sequence WHERE id = 1"
        ) as cursor:
            row = await cursor.fetchone()

        if row is None:
            await db.rollback()
            raise RuntimeError("Track ID sequence has not been initialized.")

        candidate = max(int(row[0]), TRACK_ID_MIN)
        while candidate <= TRACK_ID_MAX:
            cursor = await db.execute(
                "INSERT OR IGNORE INTO track_id_registry (track_id, allocated_at) VALUES (?, ?)",
                (candidate, time.time()),
            )
            if cursor.rowcount == 1:
                break
            candidate += 1

        if candidate > TRACK_ID_MAX:
            await db.rollback()
            raise TrackIdExhaustedError(
                "All unique four-digit track IDs (1000-9999) have been used."
            )

        await db.execute(
            "UPDATE track_id_sequence SET next_id = ? WHERE id = 1",
            (candidate + 1,),
        )
        await db.commit()
        return candidate


async def insert_detection(
    track_id: int,
    pest_type: str,
    confidence: float,
    sensor_id: str,
    timestamp: float,
    damage_percent: float | None = None,
):
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute("""
            INSERT INTO detections (track_id, pest_type, confidence, damage_percent, sensor_id, timestamp)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (track_id, pest_type, confidence, damage_percent, sensor_id, timestamp))
        if isinstance(track_id, int) and TRACK_ID_MIN <= track_id <= TRACK_ID_MAX:
            await db.execute(
                "INSERT OR IGNORE INTO track_id_registry (track_id, allocated_at) VALUES (?, ?)",
                (track_id, time.time()),
            )
        await db.commit()

async def fetch_recent_detections(limit: int | None = 50):
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        query = """
            SELECT id, track_id, pest_type, confidence, damage_percent, sensor_id, timestamp
            FROM detections
            ORDER BY id DESC
        """
        params = ()
        if limit is not None:
            query += " LIMIT ?"
            params = (limit,)
        async with db.execute(query, params) as cursor:
            rows = await cursor.fetchall()
            return [dict(row) for row in rows]

async def archive_and_clear_detections():
    async with aiosqlite.connect(DB_PATH) as db:
        await db.execute("BEGIN IMMEDIATE")
        async with db.execute("""
            INSERT INTO detection_history (
                original_detection_id, track_id, pest_type, confidence,
                damage_percent, sensor_id, timestamp, archived_at
            )
            SELECT id, track_id, pest_type, confidence, damage_percent,
                   sensor_id, timestamp, ?
            FROM detections
        """, (time.time(),)) as cursor:
            archived_count = cursor.rowcount
        await db.execute("DELETE FROM detections")
        await db.commit()
        return archived_count

async def fetch_detection_history(limit: int | None = 100):
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        query = """
            SELECT history_id, original_detection_id, track_id, pest_type,
                   confidence, sensor_id, timestamp, archived_at
            FROM detection_history
            ORDER BY history_id DESC
        """
        params = ()
        if limit is not None:
            query += " LIMIT ?"
            params = (limit,)
        async with db.execute(query, params) as cursor:
            rows = await cursor.fetchall()
            return [dict(row) for row in rows]

async def delete_detection_history(history_ids: list[int]):
    if not history_ids:
        return 0

    placeholders = ", ".join("?" for _ in history_ids)
    async with aiosqlite.connect(DB_PATH) as db:
        async with db.execute(
            f"DELETE FROM detection_history WHERE history_id IN ({placeholders})",
            history_ids,
        ) as cursor:
            deleted_count = cursor.rowcount
        await db.commit()
        return deleted_count

async def fetch_stats():
    async with aiosqlite.connect(DB_PATH) as db:
        async with db.execute("SELECT COUNT(DISTINCT track_id) FROM detections") as cursor:
            total_pests = (await cursor.fetchone())[0]

        async with db.execute("""
            SELECT pest_type, COUNT(*) as count 
            FROM detections 
            GROUP BY pest_type 
            ORDER BY count DESC
        """) as cursor:
            species_breakdown = [dict(pest_type=row[0], count=row[1]) for row in await cursor.fetchall()]

        return {
            "total_pests_logged": total_pests if total_pests else 0,
            "species_breakdown": species_breakdown
        }
