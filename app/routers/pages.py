from urllib.parse import quote

from fastapi import APIRouter, Form, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.templating import Jinja2Templates

from app.dependencies import CurrentUser, DbSession, OptionalUser
from app.services import document_service, folder_service, recent_service, share_service
from app.services.dashboard_stats import (
    build_dashboard_stats,
    build_document_rows,
    build_favorites_stats,
    build_folder_rows,
    build_trash_stats,
)
from app.services.document_service import DocumentServiceError
from app.services.pagination import paginate_rows, pager_query
from app.services.file_type_filter import (
    TYPE_FILTER_OPTIONS,
    filter_documents_by_type,
    matches_type_filter,
    normalize_type_filter,
    type_filter_label,
)

router = APIRouter(tags=["pages"])
templates = Jinja2Templates(directory="app/templates")


def _type_filter_context(type_raw: str | None) -> dict:
    key = normalize_type_filter(type_raw)
    return {
        "type_filter": key,
        "type_filter_label": type_filter_label(key),
        "type_filter_options": TYPE_FILTER_OPTIONS,
    }


@router.get("/", response_class=HTMLResponse)
async def home(user: OptionalUser):
    if user:
        return RedirectResponse(url="/dashboard", status_code=303)
    return RedirectResponse(url="/login", status_code=303)


@router.get("/dashboard", response_class=HTMLResponse)
async def dashboard(
    request: Request,
    db: DbSession,
    user: CurrentUser,
    q: str | None = None,
    type: str | None = None,
    uploaded: str | None = None,
    folder: int | None = None,
    created: str | None = None,
    folder_error: str | None = None,
    upload_warnings: str | None = None,
):
    query = (q or "").strip()
    type_key = normalize_type_filter(type)
    current_folder = None
    if folder is not None:
        current_folder = folder_service.get_user_folder(db, user, folder)
        if current_folder is None:
            return RedirectResponse(url="/dashboard", status_code=303)

    all_documents = document_service.list_documents(db, user)
    folder_rows: list[dict] = []
    folder_id = current_folder.id if current_folder else None
    if query:
        documents = document_service.search_documents(
            db, user, query, folder_id=folder_id
        )
        if current_folder and type_key == "all":
            folders = folder_service.list_folders(db, user, parent_id=folder_id)
            q_lower = query.lower()
            folders = [f for f in folders if q_lower in (f.name or "").lower()]
            folder_rows = build_folder_rows(folders, user.username)
    else:
        documents = document_service.list_documents(db, user, folder_id=folder_id)
        if type_key == "all":
            folders = folder_service.list_folders(db, user, parent_id=folder_id)
            folder_rows = build_folder_rows(folders, user.username)

    documents = filter_documents_by_type(documents, type_key)

    uploaded_count = 0
    if uploaded:
        try:
            uploaded_count = max(0, int(uploaded))
        except ValueError:
            uploaded_count = 1 if uploaded == "1" else 0

    stats = build_dashboard_stats(all_documents)
    rows = folder_rows + build_document_rows(documents, user.username)
    rows, pagination = paginate_rows(rows, request.query_params.get("page"))
    breadcrumbs = folder_service.breadcrumb_for(db, user, current_folder)

    return templates.TemplateResponse(
        request,
        "dashboard.html",
        {
            "title": current_folder.name if current_folder else "Your documents",
            "user": user,
            "rows": rows,
            "pagination": pagination,
            "pager_qs": pager_query(request),
            "stats": stats,
            "q": query,
            "uploaded": uploaded_count > 0,
            "uploaded_count": uploaded_count,
            "upload_warnings": upload_warnings,
            "folder_created": created == "1",
            "folder_error": folder_error,
            "current_folder": current_folder,
            "breadcrumbs": breadcrumbs,
            "active_nav": "documents",
            "page_mode": "documents",
            **_type_filter_context(type_key),
        },
    )


@router.get("/favorites", response_class=HTMLResponse)
async def favorites(
    request: Request,
    db: DbSession,
    user: CurrentUser,
    q: str | None = None,
    type: str | None = None,
):
    query = (q or "").strip()
    type_key = normalize_type_filter(type)
    all_favorites = document_service.list_documents(db, user, favorites_only=True)
    if query:
        documents = document_service.search_documents(
            db, user, query, favorites_only=True
        )
    else:
        documents = all_favorites
    documents = filter_documents_by_type(documents, type_key)

    # Sidebar storage still reflects all documents.
    all_documents = document_service.list_documents(db, user)
    stats = build_dashboard_stats(all_documents)
    fav_stats = build_favorites_stats(all_favorites)
    rows = build_document_rows(documents, user.username)
    rows, pagination = paginate_rows(rows, request.query_params.get("page"))

    return templates.TemplateResponse(
        request,
        "favorites.html",
        {
            "title": "Favorites",
            "user": user,
            "rows": rows,
            "pagination": pagination,
            "pager_qs": pager_query(request),
            "stats": stats,
            "fav_stats": fav_stats,
            "q": query,
            "active_nav": "favorites",
            "page_mode": "favorites",
            "current_folder": None,
            **_type_filter_context(type_key),
        },
    )


@router.get("/recent", response_class=HTMLResponse)
async def recent_page(
    request: Request,
    db: DbSession,
    user: CurrentUser,
    q: str | None = None,
    type: str | None = None,
):
    query = (q or "").strip()
    type_key = normalize_type_filter(type)
    all_opens = recent_service.list_recent_opens(db, user)
    if query:
        opens = recent_service.list_recent_opens(
            db, user, query=query, type_filter=type_key
        )
    else:
        opens = recent_service.list_recent_opens(db, user, type_filter=type_key)

    all_documents = document_service.list_documents(db, user)
    stats = build_dashboard_stats(all_documents)
    recent_stats = recent_service.build_recent_stats(db, all_opens, user)
    rows = recent_service.build_recent_rows(opens, user)
    rows, pagination = paginate_rows(rows, request.query_params.get("page"))

    return templates.TemplateResponse(
        request,
        "recent.html",
        {
            "title": "Recent",
            "user": user,
            "rows": rows,
            "pagination": pagination,
            "pager_qs": pager_query(request),
            "stats": stats,
            "recent_stats": recent_stats,
            "q": query,
            "active_nav": "recent",
            "page_mode": "recent",
            "current_folder": None,
            **_type_filter_context(type_key),
        },
    )


@router.get("/shared", response_class=HTMLResponse)
async def shared_with_me(
    request: Request,
    db: DbSession,
    user: CurrentUser,
    q: str | None = None,
    type: str | None = None,
):
    query = (q or "").strip()
    type_key = normalize_type_filter(type)
    all_shares = share_service.list_shared_with_me(db, user)
    if query:
        shares = share_service.search_shared_with_me(db, user, query)
    else:
        shares = all_shares
    if type_key != "all":
        shares = [
            s
            for s in shares
            if s.document is not None and matches_type_filter(s.document, type_key)
        ]

    all_documents = document_service.list_documents(db, user)
    stats = build_dashboard_stats(all_documents)
    shared_stats = share_service.build_shared_stats(all_shares)
    rows = share_service.build_shared_rows(shares)
    rows, pagination = paginate_rows(rows, request.query_params.get("page"))
    people = share_service.people_who_shared_with_me(db, user)

    return templates.TemplateResponse(
        request,
        "shared.html",
        {
            "title": "Shared with me",
            "user": user,
            "rows": rows,
            "pagination": pagination,
            "pager_qs": pager_query(request),
            "stats": stats,
            "shared_stats": shared_stats,
            "people": people,
            "q": query,
            "active_nav": "shared",
            "page_mode": "shared",
            "current_folder": None,
            **_type_filter_context(type_key),
        },
    )


@router.get("/trash", response_class=HTMLResponse)
async def trash_page(
    request: Request,
    db: DbSession,
    user: CurrentUser,
    q: str | None = None,
):
    query = (q or "").strip()
    all_trash_folders = folder_service.list_trash_folders(db, user)
    all_trash_documents = document_service.list_trash_documents(db, user)

    if query:
        q_lower = query.lower()
        trash_folders = [
            f
            for f in all_trash_folders
            if q_lower in folder_service.folder_display_name(f.name).lower()
        ]
        trash_documents = document_service.search_trash_documents(db, user, query)
    else:
        trash_folders = all_trash_folders
        trash_documents = all_trash_documents

    all_documents = document_service.list_documents(db, user)
    stats = build_dashboard_stats(all_documents)
    trash_stats = build_trash_stats(all_trash_folders, all_trash_documents)
    rows = build_folder_rows(trash_folders, user.username) + build_document_rows(
        trash_documents, user.username
    )
    rows, pagination = paginate_rows(rows, request.query_params.get("page"))

    return templates.TemplateResponse(
        request,
        "trash.html",
        {
            "title": "Trash",
            "user": user,
            "rows": rows,
            "pagination": pagination,
            "pager_qs": pager_query(request),
            "stats": stats,
            "trash_stats": trash_stats,
            "q": q or "",
            "active_nav": "trash",
            "page_mode": "trash",
            "current_folder": None,
        },
    )


@router.get("/search")
async def search(q: str = ""):
    return RedirectResponse(url=f"/dashboard?q={quote(q)}", status_code=303)


@router.get("/upload", response_class=HTMLResponse)
async def upload_page(
    request: Request,
    db: DbSession,
    user: CurrentUser,
    folder: int | None = None,
):
    documents = document_service.list_documents(db, user)
    current_folder = None
    if folder is not None:
        current_folder = folder_service.get_user_folder(db, user, folder)
        if current_folder is None:
            return RedirectResponse(url="/upload", status_code=303)

    return templates.TemplateResponse(
        request,
        "upload.html",
        {
            "title": "Upload",
            "user": user,
            "error": None,
            "success": None,
            "stats": build_dashboard_stats(documents),
            "active_nav": "documents",
            "q": "",
            "current_folder": current_folder,
        },
    )


@router.post("/api/folders")
async def create_folder(
    db: DbSession,
    user: CurrentUser,
    name: str = Form(...),
    parent_id: int | None = Form(None),
):
    try:
        folder = folder_service.create_folder(db, user, name, parent_id=parent_id)
    except DocumentServiceError as exc:
        if parent_id:
            target = f"/dashboard?folder={parent_id}&folder_error={quote(str(exc))}"
        else:
            target = f"/dashboard?folder_error={quote(str(exc))}"
        return RedirectResponse(url=target, status_code=303)

    if folder.parent_id:
        target = f"/dashboard?folder={folder.parent_id}&created=1"
    else:
        target = "/dashboard?created=1"
    return RedirectResponse(url=target, status_code=303)
