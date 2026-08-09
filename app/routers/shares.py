from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.dependencies import CurrentUser, DbSession
from app.services import share_service
from app.services.share_service import ShareServiceError

router = APIRouter(tags=["sharing"])


class ShareRequest(BaseModel):
    user_ids: list[int] = Field(default_factory=list)
    message: str | None = None


class CommentRequest(BaseModel):
    body: str = ""


@router.get("/api/users/suggest")
async def users_suggest(db: DbSession, user: CurrentUser, q: str = ""):
    return {"users": share_service.suggest_users(db, user, q)}


@router.post("/api/documents/{document_id}/share")
async def share_document_endpoint(
    document_id: int,
    payload: ShareRequest,
    db: DbSession,
    user: CurrentUser,
):
    try:
        shares = share_service.share_document(
            db,
            user,
            document_id,
            payload.user_ids,
            message=payload.message,
        )
    except ShareServiceError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        "ok": True,
        "shared_count": len(shares),
        "shares": share_service.list_shares_for_document(db, user, document_id),
    }


@router.get("/api/documents/{document_id}/shares")
async def list_document_shares(document_id: int, db: DbSession, user: CurrentUser):
    document = share_service.user_can_access_document(db, user, document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found")
    # Only owner sees recipient management list; recipients get empty or own view.
    if document.user_id != user.id:
        return {"shares": [], "is_owner": False}
    return {
        "shares": share_service.list_shares_for_document(db, user, document_id),
        "is_owner": True,
    }


@router.delete("/api/shares/{share_id}")
async def revoke_share_endpoint(share_id: int, db: DbSession, user: CurrentUser):
    ok = share_service.revoke_share(db, user, share_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Share not found")
    return {"ok": True}


@router.get("/api/documents/{document_id}/comments")
async def get_comments(document_id: int, db: DbSession, user: CurrentUser):
    try:
        comments = share_service.list_comments(db, user, document_id)
    except ShareServiceError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"comments": comments}


@router.post("/api/documents/{document_id}/comments")
async def post_comment(
    document_id: int,
    payload: CommentRequest,
    db: DbSession,
    user: CurrentUser,
):
    try:
        comment = share_service.add_comment(db, user, document_id, payload.body)
    except ShareServiceError as exc:
        status = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status_code=status, detail=str(exc)) from exc
    return {"ok": True, "comment": comment}


@router.get("/api/notifications")
async def get_notifications(
    db: DbSession,
    user: CurrentUser,
    unread_only: bool = True,
):
    items = share_service.list_share_notifications(
        db,
        user,
        unread_only=unread_only,
    )
    return {
        "unread_count": share_service.unread_share_count(db, user),
        "notifications": items,
    }


@router.post("/api/notifications/read")
async def mark_notifications_read(db: DbSession, user: CurrentUser):
    updated = share_service.mark_share_notifications_read(db, user)
    return {
        "ok": True,
        "updated": updated,
        "unread_count": 0,
    }
