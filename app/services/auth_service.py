from passlib.context import CryptContext
from sqlalchemy.orm import Session

from app.models.user import User

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")

AVATAR_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}
AVATAR_MAX_BYTES = 5 * 1024 * 1024


def hash_password(password: str) -> str:
    return pwd_context.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    return pwd_context.verify(password, password_hash)


def get_user_by_email(db: Session, email: str) -> User | None:
    return db.query(User).filter(User.email == email.lower().strip()).first()


def get_user_by_username(db: Session, username: str) -> User | None:
    return db.query(User).filter(User.username == username.strip()).first()


def create_user(db: Session, email: str, username: str, password: str) -> User:
    user = User(
        email=email.lower().strip(),
        username=username.strip(),
        password_hash=hash_password(password),
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def authenticate_user(db: Session, email: str, password: str) -> User | None:
    user = get_user_by_email(db, email)
    if user is None or not verify_password(password, user.password_hash):
        return None
    return user


def save_user_avatar(db: Session, user: User, raw: bytes, original_name: str) -> User:
    """Validate, resize, and persist a profile picture for the user."""
    import io
    import uuid
    from pathlib import Path

    from PIL import Image, UnidentifiedImageError

    from app.config import settings

    ext = Path(original_name or "").suffix.lower()
    if ext not in AVATAR_EXTENSIONS:
        raise ValueError("Use a PNG, JPG, or WebP image.")
    if len(raw) > AVATAR_MAX_BYTES:
        raise ValueError("Profile picture must be 5 MB or smaller.")

    try:
        image = Image.open(io.BytesIO(raw))
        image.load()
    except UnidentifiedImageError as exc:
        raise ValueError("Could not read that image file.") from exc

    image = image.convert("RGB")
    width, height = image.size
    side = min(width, height)
    left = (width - side) // 2
    top = (height - side) // 2
    image = image.crop((left, top, left + side, top + side))
    image = image.resize((256, 256), Image.Resampling.LANCZOS)

    avatars_dir = settings.upload_dir / "avatars"
    avatars_dir.mkdir(parents=True, exist_ok=True)

    if user.avatar_path:
        old = settings.upload_dir / user.avatar_path
        if old.is_file():
            try:
                old.unlink()
            except OSError:
                pass

    relative = f"avatars/{user.id}_{uuid.uuid4().hex}.jpg"
    dest = settings.upload_dir / relative
    image.save(dest, format="JPEG", quality=90, optimize=True)

    user.avatar_path = relative
    db.add(user)
    db.commit()
    db.refresh(user)
    return user
