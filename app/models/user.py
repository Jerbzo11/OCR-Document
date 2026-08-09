from datetime import datetime

from sqlalchemy import DateTime, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    username: Mapped[str] = mapped_column(String(80), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    avatar_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
    )

    documents = relationship("Document", back_populates="owner", cascade="all, delete-orphan")
    folders = relationship("Folder", back_populates="owner", cascade="all, delete-orphan")
    shares_sent = relationship(
        "DocumentShare",
        foreign_keys="DocumentShare.shared_by_user_id",
        back_populates="shared_by",
        cascade="all, delete-orphan",
    )
    shares_received = relationship(
        "DocumentShare",
        foreign_keys="DocumentShare.shared_with_user_id",
        back_populates="shared_with",
        cascade="all, delete-orphan",
    )
    comments = relationship("ShareComment", back_populates="author", cascade="all, delete-orphan")
    document_opens = relationship(
        "DocumentOpen",
        back_populates="user",
        cascade="all, delete-orphan",
    )
