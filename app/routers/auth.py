from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from fastapi.templating import Jinja2Templates

from app.dependencies import (
    CurrentUser,
    DbSession,
    OptionalUser,
    create_session_token,
)
from app.config import settings
from app.models.user import User
from app.services import auth_service

router = APIRouter(tags=["auth"])
templates = Jinja2Templates(directory="app/templates")


@router.get("/register", response_class=HTMLResponse)
async def register_form(request: Request, user: OptionalUser):
    if user:
        return RedirectResponse(url="/dashboard", status_code=303)
    return templates.TemplateResponse(
        request,
        "register.html",
        {"title": "Register", "error": None},
    )


@router.post("/register")
async def register(
    request: Request,
    db: DbSession,
    email: str = Form(...),
    username: str = Form(...),
    password: str = Form(...),
    password_confirm: str = Form(...),
):
    error = None
    email = email.strip()
    username = username.strip()

    if not email or not username or not password:
        error = "All fields are required."
    elif password != password_confirm:
        error = "Passwords do not match."
    elif len(password) < 8:
        error = "Password must be at least 8 characters."
    elif auth_service.get_user_by_email(db, email):
        error = "An account with that email already exists."
    elif auth_service.get_user_by_username(db, username):
        error = "That username is already taken."

    if error:
        return templates.TemplateResponse(
            request,
            "register.html",
            {"title": "Register", "error": error},
            status_code=400,
        )

    user = auth_service.create_user(db, email, username, password)
    response = RedirectResponse(url="/dashboard", status_code=303)
    response.set_cookie(
        key=settings.session_cookie_name,
        value=create_session_token(user.id),
        max_age=settings.session_max_age,
        httponly=True,
        samesite="lax",
    )
    return response


@router.get("/login", response_class=HTMLResponse)
async def login_form(request: Request, user: OptionalUser):
    if user:
        return RedirectResponse(url="/dashboard", status_code=303)
    return templates.TemplateResponse(
        request,
        "login.html",
        {"title": "Login", "error": None},
    )


@router.post("/login")
async def login(
    request: Request,
    db: DbSession,
    email: str = Form(...),
    password: str = Form(...),
):
    user = auth_service.authenticate_user(db, email, password)
    if user is None:
        return templates.TemplateResponse(
            request,
            "login.html",
            {"title": "Login", "error": "Invalid email or password."},
            status_code=400,
        )

    response = RedirectResponse(url="/dashboard", status_code=303)
    response.set_cookie(
        key=settings.session_cookie_name,
        value=create_session_token(user.id),
        max_age=settings.session_max_age,
        httponly=True,
        samesite="lax",
    )
    return response


@router.get("/logout")
async def logout():
    response = RedirectResponse(url="/login", status_code=303)
    response.delete_cookie(settings.session_cookie_name)
    return response


@router.get("/api/users/{user_id}/avatar")
async def user_avatar(user_id: int, db: DbSession):
    user = db.get(User, user_id)
    if user is None or not user.avatar_path:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No avatar")
    path = settings.upload_dir / user.avatar_path
    if not path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No avatar")
    return FileResponse(path, media_type="image/jpeg", filename=path.name)


@router.post("/api/profile/avatar")
async def upload_profile_avatar(
    user: CurrentUser,
    db: DbSession,
    file: UploadFile = File(...),
):
    raw = await file.read()
    try:
        updated = auth_service.save_user_avatar(db, user, raw, file.filename or "avatar.jpg")
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc)})
    return {
        "ok": True,
        "avatar_url": f"/api/users/{updated.id}/avatar?v={updated.avatar_path}",
    }
