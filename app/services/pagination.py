from __future__ import annotations

import math
from urllib.parse import urlencode

from starlette.requests import Request

ITEMS_PER_PAGE = 12


def paginate_rows(
    rows: list,
    page: int | None,
    *,
    per_page: int = ITEMS_PER_PAGE,
) -> tuple[list, dict]:
    total = len(rows)
    pages = max(1, math.ceil(total / per_page)) if total else 1
    try:
        current = int(page or 1)
    except (TypeError, ValueError):
        current = 1
    current = max(1, min(current, pages))
    start = (current - 1) * per_page
    page_rows = rows[start : start + per_page]

    numbers: list[int | str] = []
    if total > per_page:
        if pages <= 6:
            numbers = list(range(1, pages + 1))
        elif current <= 4:
            numbers = [1, 2, 3, 4, 5, "ellipsis", pages]
        elif current >= pages - 3:
            numbers = [1, "ellipsis", *range(pages - 4, pages + 1)]
        else:
            numbers = [
                1,
                "ellipsis",
                current - 1,
                current,
                current + 1,
                "ellipsis",
                pages,
            ]

    return page_rows, {
        "page": current,
        "pages": pages,
        "total": total,
        "per_page": per_page,
        "has_pages": total > per_page,
        "numbers": numbers,
        "shown": len(page_rows),
    }


def pager_query(request: Request) -> str:
    pairs = [(key, value) for key, value in request.query_params.multi_items() if key != "page"]
    return urlencode(pairs)
