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
    max_upload_size: int = Field(default=25 * 1024 * 1024, alias="MAX_UPLOAD_SIZE")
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
    }

    model_config = {
        "env_file": ".env",
        "extra": "ignore",
        "populate_by_name": True,
    }


settings = Settings()
settings.upload_dir.mkdir(parents=True, exist_ok=True)
