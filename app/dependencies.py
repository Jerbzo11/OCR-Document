from __future__ import annotations

from typing import Annotated

from fastapi import Depends, HTTPException, Request, status
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models.user import User

DbSession = Annotated[Session, Depends(get_db)]


def get_serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(settings.secret_key, salt="session")


def create_session_token(user_id: int) -> str:
    return get_serializer().dumps({"user_id": user_id})


def decode_session_token(token: str) -> int | None:
    try:
        data = get_serializer().loads(token, max_age=settings.session_max_age)
    except (BadSignature, SignatureExpired):
        return None
    user_id = data.get("user_id")
    return int(user_id) if user_id is not None else None


LOCAL_EDIT_MAX_AGE = 60 * 60 * 2  # 2 hours


def get_local_edit_serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(settings.secret_key, salt="local-edit")


def create_local_edit_token(user_id: int, document_id: int) -> str:
    return get_local_edit_serializer().dumps(
        {"user_id": user_id, "document_id": document_id}
    )


def decode_local_edit_token(token: str) -> tuple[int, int] | None:
    try:
        data = get_local_edit_serializer().loads(token, max_age=LOCAL_EDIT_MAX_AGE)
    except (BadSignature, SignatureExpired):
        return None
    user_id = data.get("user_id")
    document_id = data.get("document_id")
    if user_id is None or document_id is None:
        return None
    return int(user_id), int(document_id)


def get_optional_user(request: Request, db: DbSession) -> User | None:
    token = request.cookies.get(settings.session_cookie_name)
    if not token:
        return None
    user_id = decode_session_token(token)
    if user_id is None:
        return None
    return db.get(User, user_id)


def get_current_user(
    user: Annotated[User | None, Depends(get_optional_user)],
) -> User:
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_303_SEE_OTHER,
            headers={"Location": "/login"},
        )
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]
OptionalUser = Annotated[User | None, Depends(get_optional_user)]
