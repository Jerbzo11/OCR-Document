from __future__ import annotations

import base64
import io
import re
from html import unescape
from pathlib import Path

from docx import Document as DocxDocument
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor


EMU_PER_INCH = 914400
PX_PER_INCH = 96
EMU_PER_PX = EMU_PER_INCH / PX_PER_INCH

_TAG_RE = re.compile(r"<[^>]+>")
_BR_RE = re.compile(r"<br\s*/?>", re.I)
_BLOCK_CLOSE_RE = re.compile(r"</(p|div|h[1-6]|li|tr)>", re.I)
_IMG_RE = re.compile(r"<img\b[^>]*>", re.I)
_SRC_RE = re.compile(r"""src\s*=\s*["']([^"']+)["']""", re.I)
_WIDTH_STYLE_RE = re.compile(r"width\s*:\s*([\d.]+)\s*px", re.I)
_HEIGHT_STYLE_RE = re.compile(r"height\s*:\s*([\d.]+)\s*px", re.I)
_WIDTH_ATTR_RE = re.compile(r"""\bwidth\s*=\s*["']?([\d.]+)""", re.I)
_POS_LEFT_RE = re.compile(r"""data-pos-left\s*=\s*["']?(-?[\d.]+)""", re.I)
_POS_TOP_RE = re.compile(r"""data-pos-top\s*=\s*["']?(-?[\d.]+)""", re.I)
_POS_HEIGHT_RE = re.compile(r"""data-pos-height\s*=\s*["']?([\d.]+)""", re.I)
_ABS_RE = re.compile(r"""data-abs\s*=\s*["']?1["']?""", re.I)
_BLOCK_RE = re.compile(
    r"(?is)("
    r"<table\b[^>]*>.*?</table>|"
    r"<(?:p|h[1-3]|div|li)(?:\s[^>]*)?>.*?</(?:p|h[1-3]|div|li)>|"
    r"<img\b[^>]*>"
    r")"
)
_TR_RE = re.compile(r"(?is)<tr\b[^>]*>(.*?)</tr>")
_TD_RE = re.compile(r"(?is)<t[dh]\b([^>]*)>(.*?)</t[dh]>")
_STYLE_BG_RE = re.compile(r"background(?:-color)?\s*:\s*([^;\"']+)", re.I)
_STYLE_COLOR_RE = re.compile(r"(?:^|;)\s*color\s*:\s*([^;]+)", re.I)
_HEX_COLOR_RE = re.compile(r"#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b")
_RGB_COLOR_RE = re.compile(
    r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)",
    re.I,
)
_INLINE_SPLIT_RE = re.compile(
    r"(?is)(<img\b[^>]*>|<br\s*/?>|</?(?:span|mark|strong|b|em|i|u|s|strike|font)(?:\s[^>]*)?>)"
)


_HL_MAP = {
    "yellow": "#ffff00",
    "green": "#00ff00",
    "cyan": "#00ffff",
    "magenta": "#ff00ff",
    "blue": "#0000ff",
    "red": "#ff0000",
    "darkblue": "#00008b",
    "darkcyan": "#008b8b",
    "darkgreen": "#006400",
    "darkmagenta": "#8b008b",
    "darkred": "#8b0000",
    "darkyellow": "#808000",
    "darkgray": "#a9a9a9",
    "lightgray": "#d3d3d3",
    "black": "#000000",
}

_VML_IMAGEDATA = "{urn:schemas-microsoft-com:vml}imagedata"
_VML_SHAPE = "{urn:schemas-microsoft-com:vml}shape"
_REL_ID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"


def _toggle_on(el) -> bool | None:
    """Return True/False if OOXML on/off element exists, else None."""
    if el is None:
        return None
    val = el.get(qn("w:val"))
    if val is None:
        return True
    return val.lower() not in {"0", "false", "off"}


def _fmt_from_rpr(rpr) -> dict:
    """Extract visual run formatting from a w:rPr element."""
    if rpr is None:
        return {}
    fmt: dict = {}
    b = _toggle_on(rpr.find(qn("w:b")))
    if b is not None:
        fmt["bold"] = b
    i = _toggle_on(rpr.find(qn("w:i")))
    if i is not None:
        fmt["italic"] = i
    u = rpr.find(qn("w:u"))
    if u is not None:
        u_val = (u.get(qn("w:val")) or "single").lower()
        fmt["underline"] = u_val not in {"none", "0", "false"}
    strike = _toggle_on(rpr.find(qn("w:strike")))
    if strike is not None:
        fmt["strike"] = strike
    caps = _toggle_on(rpr.find(qn("w:caps")))
    if caps:
        fmt["caps"] = True
    small = _toggle_on(rpr.find(qn("w:smallCaps")))
    if small:
        fmt["small_caps"] = True

    color_el = rpr.find(qn("w:color"))
    if color_el is not None:
        val = (color_el.get(qn("w:val")) or "").strip()
        if val and val.lower() not in {"auto", "null"}:
            fmt["color"] = val.lstrip("#")

    shd = rpr.find(qn("w:shd"))
    if shd is not None:
        fill = (shd.get(qn("w:fill")) or "").strip()
        if fill and fill.lower() not in {"auto", "ffffff", "null"}:
            fmt["bg"] = fill.lstrip("#")

    highlight = rpr.find(qn("w:highlight"))
    if highlight is not None and "bg" not in fmt:
        name = (highlight.get(qn("w:val")) or "").strip().lower()
        if name in _HL_MAP:
            fmt["bg"] = _HL_MAP[name].lstrip("#")

    sz = rpr.find(qn("w:sz"))
    if sz is not None:
        try:
            pt = int(sz.get(qn("w:val")) or 0) / 2.0
            if pt > 0:
                fmt["size_pt"] = pt
        except (TypeError, ValueError):
            pass

    fonts = rpr.find(qn("w:rFonts"))
    if fonts is not None:
        name = (
            fonts.get(qn("w:ascii"))
            or fonts.get(qn("w:hAnsi"))
            or fonts.get(qn("w:cs"))
            or ""
        ).strip()
        if name:
            fmt["font"] = name

    vert = rpr.find(qn("w:vertAlign"))
    if vert is not None:
        v = (vert.get(qn("w:val")) or "").lower()
        if v in {"superscript", "subscript"}:
            fmt["vert"] = v
    return fmt


def _fmt_from_ppr(ppr) -> dict:
    if ppr is None:
        return {}
    fmt: dict = {}
    jc = ppr.find(qn("w:jc"))
    if jc is not None:
        align = (jc.get(qn("w:val")) or "").lower()
        align_map = {
            "center": "center",
            "right": "right",
            "both": "justify",
            "distribute": "justify",
            "left": "left",
            "start": "left",
            "end": "right",
        }
        if align in align_map:
            fmt["align"] = align_map[align]
    ind = ppr.find(qn("w:ind"))
    if ind is not None:
        for attr, key in (
            ("w:left", "margin_left_twips"),
            ("w:start", "margin_left_twips"),
            ("w:firstLine", "text_indent_twips"),
            ("w:hanging", "hanging_twips"),
        ):
            raw = ind.get(qn(attr))
            if raw:
                try:
                    fmt[key] = int(raw)
                except ValueError:
                    pass
    style = ppr.find(qn("w:pStyle"))
    if style is not None:
        sid = (style.get(qn("w:val")) or "").strip()
        if sid:
            fmt["style_id"] = sid
    return fmt


def _load_style_maps(doc: DocxDocument) -> dict[str, dict]:
    """Map styleId -> {basedOn, p_fmt, r_fmt, outline}."""
    out: dict[str, dict] = {}
    try:
        root = doc.styles.element
    except Exception:
        return out
    for style in root.findall(qn("w:style")):
        sid = (style.get(qn("w:styleId")) or "").strip()
        if not sid:
            continue
        based = style.find(qn("w:basedOn"))
        ppr = style.find(qn("w:pPr"))
        rpr = style.find(qn("w:rPr"))
        outline = None
        if ppr is not None:
            ol = ppr.find(qn("w:outlineLvl"))
            if ol is not None:
                try:
                    outline = int(ol.get(qn("w:val")) or 0)
                except ValueError:
                    outline = None
        out[sid] = {
            "basedOn": (based.get(qn("w:val")) if based is not None else None),
            "p_fmt": _fmt_from_ppr(ppr),
            "r_fmt": _fmt_from_rpr(rpr),
            "outline": outline,
            "type": style.get(qn("w:type")),
        }
    return out


def _resolve_style(style_id: str | None, style_maps: dict[str, dict]) -> dict:
    if not style_id or style_id not in style_maps:
        return {"p_fmt": {}, "r_fmt": {}, "outline": None}
    chain: list[dict] = []
    seen: set[str] = set()
    cur: str | None = style_id
    while cur and cur not in seen and cur in style_maps:
        seen.add(cur)
        chain.append(style_maps[cur])
        cur = style_maps[cur].get("basedOn")
    p_fmt: dict = {}
    r_fmt: dict = {}
    outline = None
    for node in reversed(chain):
        p_fmt.update(node.get("p_fmt") or {})
        r_fmt.update(node.get("r_fmt") or {})
        if node.get("outline") is not None:
            outline = node.get("outline")
    # HeadingN fallback even without outlineLvl
    low = style_id.lower()
    if outline is None and low.startswith("heading"):
        try:
            outline = max(0, int(low.replace("heading", "").strip() or "0") - 1)
        except ValueError:
            outline = None
    return {"p_fmt": p_fmt, "r_fmt": r_fmt, "outline": outline}


def _merge_fmt(*parts: dict) -> dict:
    out: dict = {}
    for part in parts:
        if part:
            out.update(part)
    return out


def _twips_to_px(twips: int) -> float:
    # 1440 twips = 1 inch = 96px
    return round(twips * 96 / 1440, 1)


def _paragraph_text(paragraph_el) -> str:
    """Build visible text for one paragraph (including content controls)."""
    parts: list[str] = []
    for run in paragraph_el.xpath(
        ".//w:r[not(ancestor::w:del)]"
    ):
        # Prefer local runs only when inside this paragraph tree.
        for child in run:
            if child.tag == qn("w:t") and child.text:
                parts.append(child.text)
            elif child.tag == qn("w:tab"):
                parts.append(" ")
            elif child.tag == qn("w:br"):
                parts.append("\n")
    return "".join(parts).strip()


def extract_docx_lines(path: Path) -> list[str]:
    """
    Extract readable text lines from a .docx file.

    Includes normal paragraphs, table cells, and text inside text boxes /
    shapes (common in payslips and designed Word layouts).
    """
    doc = DocxDocument(str(path))
    lines: list[str] = []
    seen: set[str] = set()

    for para in doc.element.body.iter(qn("w:p")):
        text = _paragraph_text(para)
        if not text:
            continue
        key = " ".join(text.split())
        if key in seen:
            continue
        seen.add(key)
        lines.append(text)

    if not lines:
        chunks = [t.text for t in doc.element.body.iter(qn("w:t")) if t.text and t.text.strip()]
        if chunks:
            lines.append(" ".join(chunks))

    return lines


def extract_docx_plain_text(path: Path) -> str:
    return "\n".join(extract_docx_lines(path)).strip()


def _escape_html(value: str) -> str:
    return (
        value.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def _rel_image_html(
    doc: DocxDocument,
    rid: str | None,
    *,
    width_px: int | None = None,
    height_px: int | None = None,
    left_px: float | None = None,
    top_px: float | None = None,
    absolute: bool = False,
) -> str:
    if not rid:
        return ""
    part = doc.part.related_parts.get(rid)
    if part is None:
        return ""
    raw = part.blob
    ctype = part.content_type or "image/png"
    b64 = base64.b64encode(raw).decode("ascii")
    style = "max-width:100%;height:auto;display:inline-block;"
    attrs = ['class="oe-inline-img"', f'src="data:{ctype};base64,{b64}"', 'alt="image"']
    if width_px:
        style += f"width:{width_px}px;"
        attrs.append(f'width="{width_px}"')
    if height_px:
        style += f"height:{height_px}px;"
        attrs.append(f'data-pos-height="{height_px}"')
    if absolute and left_px is not None and top_px is not None:
        attrs.append('data-abs="1"')
        attrs.append(f'data-pos-left="{int(round(left_px))}"')
        attrs.append(f'data-pos-top="{int(round(top_px))}"')
    attrs.append(f'style="{style}"')
    return f"<img {' '.join(attrs)}>"


def _drawing_extent_px(drawing_el) -> tuple[int | None, int | None]:
    if drawing_el is None:
        return None, None
    extent = drawing_el.find(qn("wp:extent"))
    if extent is None:
        return None, None
    try:
        cx = int(extent.get("cx") or 0)
        cy = int(extent.get("cy") or 0)
    except (TypeError, ValueError):
        return None, None
    w = max(40, int(cx / EMU_PER_INCH * PX_PER_INCH)) if cx > 0 else None
    h = max(20, int(cy / EMU_PER_INCH * PX_PER_INCH)) if cy > 0 else None
    return w, h


def _anchor_offsets_px(anchor_el) -> tuple[float | None, float | None]:
    if anchor_el is None or anchor_el.tag != qn("wp:anchor"):
        return None, None
    left = top = None
    simple = anchor_el.find(qn("wp:simplePos"))
    if simple is not None and (simple.get("x") or simple.get("y")):
        try:
            left = int(simple.get("x") or 0) / EMU_PER_PX
            top = int(simple.get("y") or 0) / EMU_PER_PX
            return left, top
        except (TypeError, ValueError):
            pass
    ph = anchor_el.find(qn("wp:positionH"))
    pv = anchor_el.find(qn("wp:positionV"))
    if ph is not None:
        off = ph.find(qn("wp:posOffset"))
        if off is not None and off.text:
            try:
                left = int(off.text) / EMU_PER_PX
            except ValueError:
                left = None
    if pv is not None:
        off = pv.find(qn("wp:posOffset"))
        if off is not None and off.text:
            try:
                top = int(off.text) / EMU_PER_PX
            except ValueError:
                top = None
    return left, top


def _blip_to_img_html(doc: DocxDocument, blip) -> str:
    embed = blip.get(qn("r:embed")) or blip.get(qn("r:link"))
    if not embed:
        return ""

    width_px = height_px = None
    left_px = top_px = None
    absolute = False
    node = blip.getparent()
    drawing = None
    while node is not None:
        if node.tag in (qn("wp:inline"), qn("wp:anchor")):
            drawing = node
            break
        node = node.getparent()
    if drawing is not None:
        width_px, height_px = _drawing_extent_px(drawing)
        if drawing.tag == qn("wp:anchor"):
            left_px, top_px = _anchor_offsets_px(drawing)
            if left_px is not None and top_px is not None:
                absolute = True

    return _rel_image_html(
        doc,
        embed,
        width_px=width_px,
        height_px=height_px,
        left_px=left_px,
        top_px=top_px,
        absolute=absolute,
    )


def _vml_images_html(doc: DocxDocument, container) -> list[str]:
    """Extract VML pictured images (older Word / AlternateContent fallback)."""
    out: list[str] = []
    seen: set[str] = set()
    for imagedata in container.findall(".//" + _VML_IMAGEDATA):
        rid = imagedata.get(qn("r:id")) or imagedata.get(_REL_ID)
        if not rid or rid in seen:
            continue
        seen.add(rid)
        width_px = height_px = None
        parent = imagedata.getparent()
        # climb to v:shape for style size
        node = parent
        while node is not None and not str(node.tag).endswith("}shape"):
            if node.tag == qn("w:pict"):
                break
            node = node.getparent()
        style = ""
        if node is not None:
            style = node.get("style") or ""
        wm = re.search(r"width\s*:\s*([\d.]+)(pt|in|px|cm)?", style, re.I)
        hm = re.search(r"height\s*:\s*([\d.]+)(pt|in|px|cm)?", style, re.I)

        def _css_len(m) -> int | None:
            if not m:
                return None
            val = float(m.group(1))
            unit = (m.group(2) or "px").lower()
            if unit == "pt":
                return max(20, int(val * 96 / 72))
            if unit == "in":
                return max(20, int(val * 96))
            if unit == "cm":
                return max(20, int(val * 96 / 2.54))
            return max(20, int(val))

        width_px = _css_len(wm)
        height_px = _css_len(hm)
        html = _rel_image_html(doc, rid, width_px=width_px, height_px=height_px)
        if html:
            out.append(html)
    return out


def _apply_text_fmt(html: str, fmt: dict) -> str:
    if not html:
        return ""
    if fmt.get("bold"):
        html = f"<strong>{html}</strong>"
    if fmt.get("italic"):
        html = f"<em>{html}</em>"
    if fmt.get("underline"):
        html = f"<u>{html}</u>"
    if fmt.get("strike"):
        html = f"<s>{html}</s>"
    if fmt.get("vert") == "superscript":
        html = f"<sup>{html}</sup>"
    elif fmt.get("vert") == "subscript":
        html = f"<sub>{html}</sub>"

    styles: list[str] = []
    classes: list[str] = []
    if fmt.get("color"):
        styles.append(f"color:#{fmt['color']}")
        classes.append("oe-font-color")
    if fmt.get("bg"):
        styles.append(f"background-color:#{fmt['bg']}")
        classes.append("oe-text-hl")
    if fmt.get("size_pt"):
        styles.append(f"font-size:{fmt['size_pt']}pt")
    if fmt.get("font"):
        styles.append(f"font-family:{fmt['font']}")
    if fmt.get("caps"):
        styles.append("text-transform:uppercase")
    elif fmt.get("small_caps"):
        styles.append("font-variant:small-caps")

    if styles or classes:
        cls_attr = f' class="{" ".join(classes)}"' if classes else ""
        style_attr = f' style="{";".join(styles)}"' if styles else ""
        html = f"<span{cls_attr}{style_attr}>{html}</span>"
    return html


def _run_html(doc: DocxDocument, run_el, inherited_fmt: dict | None = None) -> str:
    chunks: list[str] = []

    blips = run_el.findall(".//" + qn("a:blip"))
    if blips:
        chunks.extend(_blip_to_img_html(doc, blip) for blip in blips)
    chunks.extend(_vml_images_html(doc, run_el))

    texts: list[str] = []
    for child in run_el:
        if child.tag == qn("w:t") and child.text:
            texts.append(child.text)
        elif child.tag == qn("w:tab"):
            texts.append(" ")
        elif child.tag == qn("w:br"):
            texts.append("<br>")
        elif child.tag == qn("w:cr"):
            texts.append("<br>")

    if texts:
        raw = _escape_html("".join(texts)).replace("\n", "<br>")
        fmt = _merge_fmt(inherited_fmt or {}, _fmt_from_rpr(run_el.find(qn("w:rPr"))))
        chunks.append(_apply_text_fmt(raw, fmt))

    return "".join(c for c in chunks if c)


def _iter_inline_nodes(parent):
    """Yield inline nodes, unwrapping content controls / smart tags."""
    for child in parent:
        tag = child.tag
        if tag in (qn("w:sdt"),):
            content = child.find(qn("w:sdtContent"))
            if content is not None:
                yield from _iter_inline_nodes(content)
        elif tag in (qn("w:smartTag"), qn("w:dir"), qn("w:bdo"), qn("w:customXml")):
            yield from _iter_inline_nodes(child)
        else:
            yield child


def _inline_container_html(
    doc: DocxDocument, container, inherited_fmt: dict | None = None
) -> str:
    chunks: list[str] = []
    for child in _iter_inline_nodes(container):
        tag = child.tag
        if tag == qn("w:r"):
            chunks.append(_run_html(doc, child, inherited_fmt))
        elif tag == qn("w:hyperlink"):
            for run in child.findall(".//" + qn("w:r")):
                chunks.append(_run_html(doc, run, inherited_fmt))
        elif tag == qn("w:ins"):
            for run in child.findall(".//" + qn("w:r")):
                chunks.append(_run_html(doc, run, inherited_fmt))
        elif tag == qn("w:fldSimple"):
            for run in child.findall(".//" + qn("w:r")):
                chunks.append(_run_html(doc, run, inherited_fmt))
    return "".join(chunks)


def _heading_tag(outline: int | None, style_id: str | None) -> str:
    if outline is not None and 0 <= outline <= 2:
        return f"h{outline + 1}"
    if style_id:
        m = re.match(r"heading\s*([1-3])$", style_id, re.I)
        if m:
            return f"h{m.group(1)}"
    return "p"


def _paragraph_box_style(p_fmt: dict) -> str:
    styles: list[str] = []
    if p_fmt.get("align"):
        styles.append(f"text-align:{p_fmt['align']}")
    if p_fmt.get("margin_left_twips"):
        styles.append(f"margin-left:{_twips_to_px(p_fmt['margin_left_twips'])}px")
    if p_fmt.get("text_indent_twips"):
        styles.append(f"text-indent:{_twips_to_px(p_fmt['text_indent_twips'])}px")
    elif p_fmt.get("hanging_twips"):
        styles.append(f"text-indent:-{_twips_to_px(p_fmt['hanging_twips'])}px")
    return ";".join(styles)


def _paragraph_html(
    doc: DocxDocument,
    para_el,
    style_maps: dict[str, dict] | None = None,
) -> str:
    style_maps = style_maps or {}
    ppr = para_el.find(qn("w:pPr"))
    direct_p = _fmt_from_ppr(ppr)
    resolved = _resolve_style(direct_p.get("style_id"), style_maps)
    p_fmt = _merge_fmt(resolved.get("p_fmt") or {}, direct_p)
    r_fmt = dict(resolved.get("r_fmt") or {})

    inner = _inline_container_html(doc, para_el, r_fmt).strip()

    # Fallback: drawings/pict nested oddly (not under a direct run walk miss)
    if not inner:
        blips = para_el.findall(".//" + qn("a:blip"))
        if blips:
            inner = "".join(_blip_to_img_html(doc, blip) for blip in blips)
    if not inner:
        vml = _vml_images_html(doc, para_el)
        if vml:
            inner = "".join(vml)
    if not inner:
        return ""

    tag = _heading_tag(resolved.get("outline"), direct_p.get("style_id"))
    style_attr = _paragraph_box_style(p_fmt)
    style_html = f' style="{style_attr}"' if style_attr else ""
    return f"<{tag}{style_html}>{inner}</{tag}>"


def _normalize_visible_text(html: str) -> str:
    text = _TAG_RE.sub(" ", unescape(html or ""))
    return " ".join(text.split()).lower()


def _append_unique_html(parts: list[str], seen: set[str], html: str) -> None:
    if not html:
        return
    key = _normalize_visible_text(html)
    if key:
        if key in seen:
            return
        # Skip near-duplicates already emitted (common with Word text boxes).
        for existing in seen:
            if key == existing or (len(key) > 24 and key in existing):
                return
        seen.add(key)
    parts.append(html)


def _textbox_blocks_html(
    doc: DocxDocument,
    container,
    style_maps: dict[str, dict],
) -> list[str]:
    """Pull text from drawing text boxes so designed layouts still show content."""
    parts: list[str] = []
    seen_local: set[str] = set()
    for txbx in container.findall(".//" + qn("w:txbxContent")):
        box_parts: list[str] = []
        for child in _iter_block_elements(txbx):
            if child.tag == qn("w:p"):
                html = _paragraph_html(doc, child, style_maps)
                if html:
                    box_parts.append(html)
            elif child.tag == qn("w:tbl"):
                html = _table_html(doc, child, style_maps)
                if html:
                    box_parts.append(html)
        if not box_parts:
            continue
        box_html = '<div class="oe-textbox">' + "".join(box_parts) + "</div>"
        key = _normalize_visible_text(box_html)
        if key and key in seen_local:
            continue
        if key:
            seen_local.add(key)
        parts.append(box_html)
    return parts


def _iter_block_elements(parent):
    """Yield paragraphs/tables, unwrapping body-level content controls."""
    for child in parent:
        tag = child.tag
        if tag in (qn("w:p"), qn("w:tbl")):
            yield child
        elif tag == qn("w:sdt"):
            content = child.find(qn("w:sdtContent"))
            if content is not None:
                yield from _iter_block_elements(content)
        elif tag in (qn("w:customXml"), qn("w:smartTag")):
            yield from _iter_block_elements(child)


def _cell_shade_style(tc) -> str:
    tc_pr = tc.find(qn("w:tcPr"))
    if tc_pr is None:
        return ""
    shd = tc_pr.find(qn("w:shd"))
    if shd is None:
        return ""
    fill = (shd.get(qn("w:fill")) or "").strip()
    if not fill or fill.lower() in {"auto", "ffffff", "null"}:
        return ""
    return f' style="background-color:#{fill.lstrip("#")}"'


def _table_html(
    doc: DocxDocument,
    table_el,
    style_maps: dict[str, dict] | None = None,
) -> str:
    style_maps = style_maps or {}
    rows_html: list[str] = []
    for tr in table_el.findall(qn("w:tr")):
        cells: list[str] = []
        for tc in tr.findall(qn("w:tc")):
            cell_parts: list[str] = []
            for child in _iter_block_elements(tc):
                if child.tag == qn("w:p"):
                    piece = _paragraph_html(doc, child, style_maps)
                    if piece:
                        # keep block tags in cells so headings/align survive
                        cell_parts.append(piece)
                elif child.tag == qn("w:tbl"):
                    nested = _table_html(doc, child, style_maps)
                    if nested:
                        cell_parts.append(nested)
            # text boxes nested inside drawings in this cell
            cell_parts.extend(_textbox_blocks_html(doc, tc, style_maps))
            shade = _cell_shade_style(tc)
            cells.append(f"<td{shade}>{''.join(cell_parts) or '<br>'}</td>")
        rows_html.append(f"<tr>{''.join(cells)}</tr>")
    if not rows_html:
        return ""
    return f'<table class="oe-inline-table"><tbody>{"".join(rows_html)}</tbody></table>'


def _drawingml_text_html(container) -> list[str]:
    """Collect DrawingML / shape text (a:t) not stored as normal w:t runs."""
    a_t = "{http://schemas.openxmlformats.org/drawingml/2006/main}t"
    chunks: list[str] = []
    seen: set[str] = set()
    for el in container.iter(a_t):
        text = (el.text or "").strip()
        if not text:
            continue
        key = " ".join(text.split())
        if key in seen:
            continue
        seen.add(key)
        chunks.append(f"<p class='oe-shape-text'>{_escape_html(text)}</p>")
    return chunks


def docx_to_editor_html(path: Path) -> str:
    """Convert a .docx into editor/preview HTML, including embedded pictures."""
    doc = DocxDocument(str(path))
    style_maps = _load_style_maps(doc)
    parts: list[str] = []
    seen: set[str] = set()
    body = doc.element.body

    # Prefer text-box content for designed layouts (payslips, certificates).
    for box in _textbox_blocks_html(doc, body, style_maps):
        _append_unique_html(parts, seen, box)

    for child in _iter_block_elements(body):
        if child.tag == qn("w:p"):
            html = _paragraph_html(doc, child, style_maps)
            # Keep images even when accompanying text already came from text boxes.
            if html and ("<img" in html or _normalize_visible_text(html)):
                if "<img" in html and not _normalize_visible_text(html):
                    parts.append(html)
                else:
                    _append_unique_html(parts, seen, html)
        elif child.tag == qn("w:tbl"):
            html = _table_html(doc, child, style_maps)
            _append_unique_html(parts, seen, html)

    joined = "\n".join(parts)
    visible = _normalize_visible_text(joined)
    if len(visible) < 20:
        for bit in _drawingml_text_html(body):
            _append_unique_html(parts, seen, bit)
        joined = "\n".join(parts)

    return joined if joined.strip() else "<p><br></p>"


def html_to_text(html: str) -> str:
    text = html or ""
    text = _BR_RE.sub("\n", text)
    text = _BLOCK_CLOSE_RE.sub("\n", text)
    text = _IMG_RE.sub("\n", text)
    text = _TAG_RE.sub("", text)
    text = unescape(text)
    text = text.replace("\xa0", " ")
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _px_to_emu(px: float) -> int:
    return max(0, int(round(float(px) * EMU_PER_PX)))


def _attr_float(tag: str, pattern) -> float | None:
    m = pattern.search(tag or "")
    if not m:
        return None
    try:
        return float(m.group(1))
    except ValueError:
        return None


def _decode_image_src(src: str) -> io.BytesIO | None:
    if not src:
        return None
    if src.startswith("data:") and "," in src:
        _header, b64 = src.split(",", 1)
        try:
            raw = base64.b64decode(b64)
        except Exception:
            return None
        return io.BytesIO(raw)
    return None


def _float_inline_picture(inline_shape, left_px: float, top_px: float) -> None:
    """Convert a python-docx inline picture into an absolutely positioned float."""
    from docx.oxml import parse_xml
    from xml.sax.saxutils import escape

    inline = inline_shape._inline
    drawing = inline.getparent()
    if drawing is None:
        return

    extent = inline.find(qn("wp:extent"))
    effect = inline.find(qn("wp:effectExtent"))
    doc_pr = inline.find(qn("wp:docPr"))
    cnv = inline.find(qn("wp:cNvGraphicFramePr"))
    graphic = inline.find(qn("a:graphic"))
    if extent is None or graphic is None:
        return

    cx = extent.get("cx") or "0"
    cy = extent.get("cy") or "0"
    left_emu = _px_to_emu(left_px)
    top_emu = _px_to_emu(top_px)
    doc_pr_id = "1"
    doc_pr_name = "Picture"
    if doc_pr is not None:
        doc_pr_id = escape(str(doc_pr.get("id") or "1"))
        doc_pr_name = escape(str(doc_pr.get("name") or "Picture"), {'"': "&quot;"})

    anchor = parse_xml(
        '<wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="251658240" '
        'behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">'
        '<wp:simplePos x="0" y="0"/>'
        f'<wp:positionH relativeFrom="margin"><wp:posOffset>{left_emu}</wp:posOffset></wp:positionH>'
        f'<wp:positionV relativeFrom="margin"><wp:posOffset>{top_emu}</wp:posOffset></wp:positionV>'
        f'<wp:extent cx="{cx}" cy="{cy}"/>'
        '<wp:effectExtent l="0" t="0" r="0" b="0"/>'
        "<wp:wrapNone/>"
        f'<wp:docPr id="{doc_pr_id}" name="{doc_pr_name}"/>'
        "<wp:cNvGraphicFramePr>"
        '<a:graphicFrameLocks noChangeAspect="1"/>'
        "</wp:cNvGraphicFramePr>"
        "</wp:anchor>"
    )

    # Prefer original effectExtent / cNv if present
    if effect is not None:
        old_effect = anchor.find(qn("wp:effectExtent"))
        if old_effect is not None:
            anchor.replace(old_effect, effect)
    if cnv is not None:
        old_cnv = anchor.find(qn("wp:cNvGraphicFramePr"))
        if old_cnv is not None:
            anchor.replace(old_cnv, cnv)

    anchor.append(graphic)
    drawing.remove(inline)
    drawing.append(anchor)


def _add_picture_from_src(
    paragraph,
    src: str,
    width_px: float | None,
    *,
    height_px: float | None = None,
    left_px: float | None = None,
    top_px: float | None = None,
) -> None:
    stream = _decode_image_src(src)
    if stream is None:
        return

    width = Inches(max(0.2, (width_px or 420) / PX_PER_INCH))
    height = None
    if height_px and height_px > 0:
        height = Inches(max(0.2, height_px / PX_PER_INCH))

    run = paragraph.add_run()
    try:
        if height is not None:
            shape = run.add_picture(stream, width=width, height=height)
        else:
            shape = run.add_picture(stream, width=width)
    except Exception:
        stream.seek(0)
        try:
            shape = run.add_picture(stream)
        except Exception:
            return

    if left_px is not None and top_px is not None:
        try:
            _float_inline_picture(shape, left_px, top_px)
        except Exception:
            # Keep inline picture if floating conversion fails
            return


def _width_from_img_tag(tag: str) -> float | None:
    return _attr_float(tag, _WIDTH_STYLE_RE) or _attr_float(tag, _WIDTH_ATTR_RE)


def _height_from_img_tag(tag: str) -> float | None:
    return _attr_float(tag, _HEIGHT_STYLE_RE) or _attr_float(tag, _POS_HEIGHT_RE)


def _abs_pos_from_img_tag(tag: str) -> tuple[float, float] | None:
    left = _attr_float(tag, _POS_LEFT_RE)
    top = _attr_float(tag, _POS_TOP_RE)
    if left is None or top is None:
        return None
    if not _ABS_RE.search(tag or ""):
        # still accept explicit left/top even without data-abs
        pass
    return left, top


def _add_picture_from_img_tag(paragraph, tag: str) -> None:
    src_m = _SRC_RE.search(tag or "")
    if not src_m:
        return
    pos = _abs_pos_from_img_tag(tag)
    _add_picture_from_src(
        paragraph,
        src_m.group(1),
        _width_from_img_tag(tag),
        height_px=_height_from_img_tag(tag),
        left_px=pos[0] if pos else None,
        top_px=pos[1] if pos else None,
    )


def _normalize_hex_color(value: str | None) -> str | None:
    if not value:
        return None
    raw = value.strip().rstrip(";")
    low = raw.lower()
    if low in {"transparent", "inherit", "initial", "currentcolor", "none"}:
        return None
    m = _HEX_COLOR_RE.search(raw)
    if m:
        hex_v = m.group(1)
        if len(hex_v) == 3:
            hex_v = "".join(ch * 2 for ch in hex_v)
        return hex_v.upper()
    m = _RGB_COLOR_RE.search(raw)
    if m:
        return "{:02X}{:02X}{:02X}".format(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    return None


def _styles_from_open_tag(tag: str) -> dict[str, str]:
    out: dict[str, str] = {}
    style_m = re.search(r"""style\s*=\s*["']([^"']*)["']""", tag or "", re.I)
    blob = style_m.group(1) if style_m else ""
    if blob:
        # Prefer explicit color: but ignore if it's part of border-color/background-color handled separately
        for part in blob.split(";"):
            part = part.strip()
            if not part:
                continue
            if ":" not in part:
                continue
            key, val = part.split(":", 1)
            key = key.strip().lower()
            val = val.strip()
            if key == "color":
                hx = _normalize_hex_color(val)
                if hx:
                    out["color"] = hx
            elif key in {"background", "background-color"}:
                hx = _normalize_hex_color(val)
                if hx:
                    out["bg"] = hx
    # font color="..."
    font_m = re.search(r"""\bcolor\s*=\s*["']?#?([0-9a-fA-F]{3,6})["']?""", tag or "", re.I)
    if font_m and "color" not in out:
        hx = _normalize_hex_color("#" + font_m.group(1))
        if hx:
            out["color"] = hx
    # class-based highlight from editor
    if re.search(r"""\bclass\s*=\s*["'][^"']*\boe-text-hl\b""", tag or "", re.I):
        out.setdefault("bg", "FFFF00")
    if re.search(r"""\bclass\s*=\s*["'][^"']*\boe-font-color\b""", tag or "", re.I):
        pass
    return out


def _set_run_font_color(run, color_hex: str) -> None:
    try:
        run.font.color.rgb = RGBColor.from_string(color_hex)
    except Exception:
        try:
            run.font.color.rgb = RGBColor(
                int(color_hex[0:2], 16),
                int(color_hex[2:4], 16),
                int(color_hex[4:6], 16),
            )
        except Exception:
            return


def _set_run_shading(run, color_hex: str) -> None:
    """Arbitrary background highlight for a text run (Word shading)."""
    from docx.oxml import OxmlElement

    r_pr = run._element.get_or_add_rPr()
    for old in r_pr.findall(qn("w:shd")):
        r_pr.remove(old)
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), color_hex)
    r_pr.append(shd)


def _apply_run_format(run, fmt: dict) -> None:
    if fmt.get("bold"):
        run.bold = True
    if fmt.get("italic"):
        run.italic = True
    if fmt.get("underline"):
        run.underline = True
    if fmt.get("strike"):
        run.font.strike = True
    if fmt.get("color"):
        _set_run_font_color(run, fmt["color"])
    if fmt.get("bg"):
        _set_run_shading(run, fmt["bg"])


def _add_inline_html(paragraph, fragment: str) -> None:
    """Add text + images from an inline HTML fragment, preserving color/highlight."""
    stack: list[dict] = [{}]
    tokens = _INLINE_SPLIT_RE.split(fragment or "")
    for tok in tokens:
        if not tok:
            continue
        if tok.startswith("<"):
            low = tok.lower().strip()
            if low.startswith("<img"):
                _add_picture_from_img_tag(paragraph, tok)
                continue
            if low.startswith("<br"):
                paragraph.add_run().add_break()
                continue
            if low.startswith("</"):
                if len(stack) > 1:
                    stack.pop()
                continue

            fmt = dict(stack[-1])
            if low.startswith("<strong") or re.match(r"<b(\s|>|/)", low):
                fmt["bold"] = True
            elif low.startswith("<em") or re.match(r"<i(\s|>|/)", low):
                fmt["italic"] = True
            elif re.match(r"<u(\s|>|/)", low):
                fmt["underline"] = True
            elif low.startswith("<strike") or re.match(r"<s(\s|>|/)", low):
                fmt["strike"] = True
            elif (
                low.startswith("<span")
                or low.startswith("<mark")
                or low.startswith("<font")
            ):
                styles = _styles_from_open_tag(tok)
                if styles.get("color"):
                    fmt["color"] = styles["color"]
                if styles.get("bg"):
                    fmt["bg"] = styles["bg"]
            stack.append(fmt)
            if tok.rstrip().endswith("/>"):
                stack.pop()
            continue

        text = unescape(tok).replace("\xa0", " ")
        # leftover plain tags unlikely here
        text = _TAG_RE.sub("", text)
        if not text:
            continue
        run = paragraph.add_run(text)
        _apply_run_format(run, stack[-1])


def _set_cell_shading(cell, color_hex: str) -> None:
    from docx.oxml import OxmlElement

    tc = cell._tc
    tc_pr = tc.get_or_add_tcPr()
    for old in tc_pr.findall(qn("w:shd")):
        tc_pr.remove(old)
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), color_hex)
    tc_pr.append(shd)


def _add_table_from_html(doc: DocxDocument, table_html: str) -> None:
    rows_html = _TR_RE.findall(table_html or "")
    grid: list[list[tuple[str, str]]] = []
    for row_html in rows_html:
        cells = _TD_RE.findall(row_html)
        if cells:
            grid.append([(attrs or "", inner or "") for attrs, inner in cells])
    if not grid:
        return

    col_count = max(len(row) for row in grid)
    table = doc.add_table(rows=len(grid), cols=col_count)
    try:
        table.style = "Table Grid"
    except Exception:
        pass

    for r_idx, row in enumerate(grid):
        for c_idx in range(col_count):
            cell = table.cell(r_idx, c_idx)
            cell.text = ""
            para = cell.paragraphs[0]

            if c_idx >= len(row):
                continue
            attrs, inner = row[c_idx]
            style_m = re.search(r"""style\s*=\s*["']([^"']*)["']""", attrs, re.I)
            if style_m:
                bg_m = _STYLE_BG_RE.search(style_m.group(1))
                if bg_m:
                    bg = _normalize_hex_color(bg_m.group(1))
                    if bg:
                        _set_cell_shading(cell, bg)

            if not inner.strip() or inner.strip().lower() == "<br>":
                continue
            _add_inline_html(para, inner)


def html_to_docx_bytes(html: str) -> bytes:
    """Build a .docx from editor HTML, preserving pictures when possible."""
    doc = DocxDocument()
    # Keep floats from collapsing: first anchor paragraph then body flow
    source = html or "<p><br></p>"
    blocks = _BLOCK_RE.findall(source)

    abs_tags: list[str] = []
    flow_blocks: list[str] = []

    def consider_img_tags(chunk: str) -> str:
        """Pull absolutely-positioned imgs out so they can float; return remaining HTML."""
        kept: list[str] = []
        last = 0
        for m in _IMG_RE.finditer(chunk or ""):
            tag = m.group(0)
            if _abs_pos_from_img_tag(tag):
                abs_tags.append(tag)
                kept.append(chunk[last : m.start()])
                last = m.end()
            else:
                kept.append(chunk[last : m.end()])
                last = m.end()
        kept.append(chunk[last:])
        return "".join(kept)

    if not blocks:
        text = html_to_text(source)
        imgs = _IMG_RE.findall(source)
        for tag in imgs:
            if _abs_pos_from_img_tag(tag):
                abs_tags.append(tag)
            else:
                flow_blocks.append(tag)
        if text:
            for line in text.split("\n"):
                flow_blocks.append(f"<p>{line}</p>" if line.strip() else "<p><br></p>")
    else:
        for block in blocks:
            low = block.lower()
            if low.startswith("<img"):
                if _abs_pos_from_img_tag(block):
                    abs_tags.append(block)
                else:
                    flow_blocks.append(block)
                continue
            cleaned = consider_img_tags(block)
            # Drop empty paragraphs created solely by abs images
            inner = re.sub(r"(?is)^<[^>]+>", "", cleaned)
            inner = re.sub(r"(?is)</[^>]+>$", "", inner)
            if not inner.strip() or inner.strip().lower() == "<br>":
                if _IMG_RE.search(cleaned):
                    flow_blocks.append(cleaned)
                continue
            flow_blocks.append(cleaned)

    # Floating objects first (anchored to start of document / margin)
    if abs_tags:
        holder = doc.add_paragraph()
        for tag in abs_tags:
            _add_picture_from_img_tag(holder, tag)

    if not flow_blocks and not abs_tags:
        doc.add_paragraph("")
    else:
        for block in flow_blocks:
            low = block.lower()
            if low.startswith("<img"):
                p = doc.add_paragraph()
                _add_picture_from_img_tag(p, block)
                continue
            if low.startswith("<table"):
                _add_table_from_html(doc, block)
                continue

            style = None
            if low.startswith("<h1"):
                style = "Heading 1"
            elif low.startswith("<h2"):
                style = "Heading 2"
            elif low.startswith("<h3"):
                style = "Heading 3"

            inner = re.sub(r"(?is)^<[^>]+>", "", block)
            inner = re.sub(r"(?is)</[^>]+>$", "", inner)
            p = doc.add_paragraph(style=style)
            if not inner.strip() or inner.strip().lower() == "<br>":
                continue
            _add_inline_html(p, inner)
            if style and p.runs:
                if style == "Heading 1":
                    p.runs[0].font.size = Pt(20)
                elif style == "Heading 2":
                    p.runs[0].font.size = Pt(16)

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()
