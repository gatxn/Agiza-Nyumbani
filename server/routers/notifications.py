"""In-app notifications: list own, mark read, unread count."""

from fastapi import APIRouter, Depends

from ..db import new_id
from ..security import get_current_user, get_db

router = APIRouter(prefix="/api/notifications", tags=["notifications"])


@router.get("")
def list_notifications(user: dict = Depends(get_current_user),
                       conn=Depends(get_db)):
    rows = conn.execute(
        "SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 100",
        (user["id"],),
    ).fetchall()
    return {"notifications": [dict(r) for r in rows]}


@router.get("/unread-count")
def unread_count(user: dict = Depends(get_current_user), conn=Depends(get_db)):
    row = conn.execute(
        "SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND is_read = 0", (user["id"],)
    ).fetchone()
    return {"count": row["c"]}


@router.patch("/read")
def mark_read(payload: dict, user: dict = Depends(get_current_user), conn=Depends(get_db)):
    ids = payload.get("ids") or []
    if ids:
        placeholders = ",".join("?" for _ in ids)
        conn.execute(
            f"UPDATE notifications SET is_read = 1 WHERE user_id = ? AND id IN ({placeholders})",
            [user["id"], *ids],
        )
    else:
        conn.execute("UPDATE notifications SET is_read = 1 WHERE user_id = ?", (user["id"],))
    conn.commit()
    row = conn.execute(
        "SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND is_read = 0", (user["id"],)
    ).fetchone()
    return {"count": row["c"]}


@router.post("/mark-all-read")
def mark_all_read(user: dict = Depends(get_current_user), conn=Depends(get_db)):
    conn.execute("UPDATE notifications SET is_read = 1 WHERE user_id = ?", (user["id"],))
    conn.commit()
    return {"count": 0}