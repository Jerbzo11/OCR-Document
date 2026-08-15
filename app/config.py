from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings


BASE_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    app_name: str = "DocManager"
    secret_key: str = Field(
        default="change-me-in-production-use-a-long-random-string",
        alias="SECRET_KEY",
    )
    database_url: str = Field(
        default=f"sqlite:///{BASE_DIR / 'docmanager.db'}",
        alias="DATABASE_URL",
    )
    upload_dir: Path = Field(default=BASE_DIR / "uploads", alias="UPLOAD_DIR")
    # 0 = unlimited. Multipart parser uses multipart_max_part_size for streaming.
    max_upload_size: int = Field(default=0, alias="MAX_UPLOAD_SIZE")
    multipart_max_part_size: int = Field(
        default=100 * 1024 * 1024 * 1024,  # 100 GB practical ceiling for Starlette
        alias="MULTIPART_MAX_PART_SIZE",
    )
    session_cookie_name: str = "session"
    session_max_age: int = 60 * 60 * 24 * 7  # 7 days
    allowed_extensions: set[str] = {
        ".png",
        ".jpg",
        ".jpeg",
        ".tiff",
        ".tif",
        ".pdf",
        ".docx",
        ".xlsx",
        ".pptx",
        ".txt",
        ".mp4",
        ".webm",
        ".mov",
        ".mkv",
        ".avi",
        ".m4v",
        ".wmv",
        ".mpeg",
        ".mpg",
        ".3gp",
    }

    model_config = {
        "env_file": ".env",
        "extra": "ignore",
        "populate_by_name": True,
    }


settings = Settings()
settings.upload_dir.mkdir(parents=True, exist_ok=True)


def multipart_part_limit() -> int:
    """Bytes allowed per multipart form part (Starlette requires a positive ceiling)."""
    if settings.max_upload_size > 0:
        return settings.max_upload_size
    return settings.multipart_max_part_size
