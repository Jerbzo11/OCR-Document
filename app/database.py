from collections.abc import Generator

from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import settings


connect_args = {"check_same_thread": False} if settings.database_url.startswith("sqlite") else {}
engine = create_engine(settings.database_url, connect_args=connect_args)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


class Base(DeclarativeBase):
    pass


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _ensure_sqlite_columns() -> None:
    """Add newly introduced columns on existing SQLite databases."""
    if not settings.database_url.startswith("sqlite"):
        return
    inspector = inspect(engine)
    tables = set(inspector.get_table_names())
    with engine.begin() as conn:
        if "documents" in tables:
            columns = {col["name"] for col in inspector.get_columns("documents")}
            if "is_favorite" not in columns:
                conn.execute(
                    text("ALTER TABLE documents ADD COLUMN is_favorite BOOLEAN NOT NULL DEFAULT 0")
                )
            if "folder_id" not in columns:
                conn.execute(text("ALTER TABLE documents ADD COLUMN folder_id INTEGER"))
            if "edit_version" not in columns:
                conn.execute(
                    text("ALTER TABLE documents ADD COLUMN edit_version INTEGER NOT NULL DEFAULT 0")
                )
            if "deleted_at" not in columns:
                conn.execute(text("ALTER TABLE documents ADD COLUMN deleted_at DATETIME"))
        if "folders" in tables:
            folder_cols = {col["name"] for col in inspector.get_columns("folders")}
            if "deleted_at" not in folder_cols:
                conn.execute(text("ALTER TABLE folders ADD COLUMN deleted_at DATETIME"))
        if "document_shares" in tables:
            share_cols = {col["name"] for col in inspector.get_columns("document_shares")}
            if "is_read" not in share_cols:
                conn.execute(
                    text(
                        "ALTER TABLE document_shares "
                        "ADD COLUMN is_read BOOLEAN NOT NULL DEFAULT 0"
                    )
                )
        if "users" in tables:
            user_cols = {col["name"] for col in inspector.get_columns("users")}
            if "avatar_path" not in user_cols:
                conn.execute(text("ALTER TABLE users ADD COLUMN avatar_path VARCHAR(500)"))

def init_db() -> None:
    # Import models so metadata is registered before create_all.
    from app.models import document, folder, recent, share, user  # noqa: F401

    Base.metadata.create_all(bind=engine)
    _ensure_sqlite_columns()
