#!/usr/bin/env python3
"""Zero-dependency static PWA builder for 小问号科学屋.

Scans `episodes/*.html` and optional `covers/*`, validates episode metadata &
standalone SVG covers, injects canonical shell bridge files, hashes final
outputs, and writes a portable static PWA to `dist/`.
"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

VALID_CATEGORIES = {"weather", "animals", "plants", "body", "space", "life"}
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,48}$")
CUSTOM_COVER_EXTS = (".png", ".jpg", ".jpeg", ".webp")
SVG_NS_TAG = "{http://www.w3.org/2000/svg}svg"


def configure_console() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconf = getattr(stream, "reconfigure", None)
        if callable(reconf):
            try:
                reconf(errors="replace")
            except Exception:
                pass


def normalize_lf(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def sha256_short(data: bytes, length: int = 8) -> str:
    return hashlib.sha256(data).hexdigest()[:length]


def extract_episode_meta(html: str, src_path: Path) -> dict[str, Any]:
    if 'id="episode-meta"' not in html:
        raise ValueError(
            f'{src_path.name}: must contain exact double-quoted id="episode-meta" (required by SW validation).'
        )
    if "__EPISODE_API__" not in html:
        raise ValueError(f"{src_path.name}: missing window.__EPISODE_API__ shell integration hook.")
    if 'id="episode-bridge-script"' in html:
        raise ValueError(f"{src_path.name}: appears to be an already-built dist/ HTML file (contains episode-bridge-script).")

    m = re.search(
        r'<script[^>]*\bid="episode-meta"[^>]*>(.*?)</script>',
        html,
        flags=re.DOTALL | re.IGNORECASE,
    )
    if not m:
        raise ValueError(f"{src_path.name}: missing <script id=\"episode-meta\" type=\"application/json\"> in <head>.")
    try:
        meta = json.loads(m.group(1))
    except json.JSONDecodeError as exc:
        raise ValueError(f"{src_path.name}: invalid JSON in #episode-meta: {exc}") from exc

    if not isinstance(meta, dict):
        raise ValueError(f"{src_path.name}: #episode-meta must be a JSON object.")

    ep_id = str(meta.get("id", "")).strip()
    if not SLUG_RE.match(ep_id):
        raise ValueError(
            f"{src_path.name}: invalid episode id '{ep_id}'. Must match ^[a-z0-9][a-z0-9-]{{1,48}}$."
        )

    title = str(meta.get("title", "")).strip()
    if not title:
        raise ValueError(f"{src_path.name}: #episode-meta missing non-empty 'title'.")

    category = str(meta.get("category", "")).strip()
    if category not in VALID_CATEGORIES:
        raise ValueError(
            f"{src_path.name}: invalid category '{category}'. Allowed: {sorted(VALID_CATEGORIES)}."
        )

    return {
        "id": ep_id,
        "title": title,
        "category": category,
        "themeColor": str(meta.get("themeColor", "#5BB6E8")).strip() or "#5BB6E8",
        "order": int(meta.get("order", 9999)),
    }


def extract_and_validate_cover_svg(html: str, src_path: Path) -> bytes:
    m = re.search(
        r'<template[^>]*\bid=["\']episode-cover-svg["\'][^>]*>(.*?)</template>',
        html,
        flags=re.DOTALL | re.IGNORECASE,
    )
    if not m:
        raise ValueError(f"{src_path.name}: missing <template id=\"episode-cover-svg\"> (and no custom cover found).")

    raw_svg = normalize_lf(m.group(1)).strip()
    svg_open = re.search(r"<svg\b[^>]*>", raw_svg, flags=re.IGNORECASE)
    if not svg_open:
        raise ValueError(f"{src_path.name}: #episode-cover-svg does not contain an <svg> element.")

    open_tag = svg_open.group(0)
    if "xmlns=" not in open_tag:
        patched_tag = open_tag[:-1] + ' xmlns="http://www.w3.org/2000/svg">'
        raw_svg = raw_svg[: svg_open.start()] + patched_tag + raw_svg[svg_open.end() :]

    if "var(--" in raw_svg:
        raise ValueError(f"{src_path.name}: cover SVG uses CSS custom properties `var(--...)` which fail in <img>.")

    # Verify XML well-formedness & root SVG namespace + viewBox
    try:
        root = ET.fromstring(raw_svg)
    except ET.ParseError as exc:
        raise ValueError(f"{src_path.name}: cover SVG is not valid XML: {exc}") from exc

    if root.tag != SVG_NS_TAG:
        raise ValueError(f"{src_path.name}: cover SVG root tag must be {SVG_NS_TAG}, got {root.tag}.")
    if "viewBox" not in root.attrib:
        raise ValueError(f"{src_path.name}: cover SVG must define a viewBox attribute.")

    # Verify every url(#ref) resolves to an id declared inside this standalone cover SVG
    defined_ids = {el.attrib["id"] for el in root.iter() if "id" in el.attrib}
    used_refs = set(re.findall(r"url\(#([^)\s\"']+)\)", raw_svg))
    missing_refs = sorted(used_refs - defined_ids)
    if missing_refs:
        raise ValueError(
            f"{src_path.name}: cover SVG references undefined url(#...) ids: {', '.join(missing_refs)}"
        )

    return (raw_svg + "\n").encode("utf-8")


def find_custom_cover(covers_dir: Path, ep_id: str, src_stem: str) -> Path | None:
    if not covers_dir.exists():
        return None
    for candidate_stem in (ep_id, src_stem):
        for ext in CUSTOM_COVER_EXTS:
            p = covers_dir / f"{candidate_stem}{ext}"
            if p.is_file():
                return p
    return None


def inject_bridge(html: str, head_snippet: str, body_js: str, src_path: Path) -> str:
    head_match = re.search(r"</head>", html, flags=re.IGNORECASE)
    if not head_match:
        raise ValueError(f"{src_path.name}: missing </head> closing tag.")
    html = html[: head_match.start()] + "\n" + head_snippet.strip() + "\n" + html[head_match.start() :]

    body_matches = list(re.finditer(r"</body>", html, flags=re.IGNORECASE))
    if not body_matches:
        raise ValueError(f"{src_path.name}: missing </body> closing tag.")
    last_body = body_matches[-1]
    bridge_tag = f'\n  <script id="episode-bridge-script">\n{body_js.strip()}\n  </script>\n'
    html = html[: last_body.start()] + bridge_tag + html[last_body.start() :]
    return html


def build(root_dir: Path) -> int:
    shell_dir = root_dir / "app-shell"
    episodes_dir = root_dir / "episodes"
    covers_dir = root_dir / "covers"
    dist_dir = root_dir / "dist"

    required_shell_files = [
        shell_dir / "index.html",
        shell_dir / "sw.js",
        shell_dir / "manifest.webmanifest",
        shell_dir / "episode-bridge-head.html",
        shell_dir / "episode-bridge-body.js",
        shell_dir / "icons" / "icon-192.png",
        shell_dir / "icons" / "icon-512.png",
        shell_dir / "icons" / "icon-maskable-512.png",
    ]
    for req in required_shell_files:
        if not req.is_file():
            raise FileNotFoundError(f"Missing required app-shell file: {req}")

    head_snippet = normalize_lf((shell_dir / "episode-bridge-head.html").read_text(encoding="utf-8-sig"))
    body_js = normalize_lf((shell_dir / "episode-bridge-body.js").read_text(encoding="utf-8-sig"))

    # Clean dist/ completely before writing
    if dist_dir.exists():
        shutil.rmtree(dist_dir)
    (dist_dir / "episodes").mkdir(parents=True, exist_ok=True)
    (dist_dir / "covers").mkdir(parents=True, exist_ok=True)
    (dist_dir / "icons").mkdir(parents=True, exist_ok=True)

    # Copy static shell files & compute deterministic __SHELL_HASH__
    shell_hasher = hashlib.sha256()

    index_bytes = normalize_lf((shell_dir / "index.html").read_text(encoding="utf-8-sig")).encode("utf-8")
    (dist_dir / "index.html").write_bytes(index_bytes)
    shell_hasher.update(index_bytes)

    manifest_bytes = normalize_lf((shell_dir / "manifest.webmanifest").read_text(encoding="utf-8-sig")).encode("utf-8")
    (dist_dir / "manifest.webmanifest").write_bytes(manifest_bytes)
    shell_hasher.update(manifest_bytes)

    for icon_name in ("icon-192.png", "icon-512.png", "icon-maskable-512.png"):
        icon_bytes = (shell_dir / "icons" / icon_name).read_bytes()
        (dist_dir / "icons" / icon_name).write_bytes(icon_bytes)
        shell_hasher.update(icon_bytes)

    shell_hash = shell_hasher.hexdigest()[:8]
    sw_text = normalize_lf((shell_dir / "sw.js").read_text(encoding="utf-8-sig"))
    sw_text = sw_text.replace("__SHELL_HASH__", shell_hash)
    (dist_dir / "sw.js").write_bytes(sw_text.encode("utf-8"))
    (dist_dir / ".nojekyll").write_bytes(b"")

    # Discover and process all source episodes
    source_files = sorted(episodes_dir.glob("*.html"), key=lambda p: p.name)
    if not source_files:
        raise RuntimeError(f"No episode *.html files found in {episodes_dir}")

    seen_ids: set[str] = set()
    catalog_entries: list[dict[str, Any]] = []

    for src in source_files:
        raw_html = normalize_lf(src.read_text(encoding="utf-8-sig"))
        meta = extract_episode_meta(raw_html, src)
        ep_id = meta["id"]
        if ep_id in seen_ids:
            raise ValueError(f"Duplicate episode id '{ep_id}' found in {src.name}.")
        seen_ids.add(ep_id)

        # Resolve cover (custom image in covers/ takes priority over embedded SVG template)
        custom_cover = find_custom_cover(covers_dir, ep_id, src.stem)
        if custom_cover is not None:
            cover_ext = custom_cover.suffix.lower()
            cover_bytes = custom_cover.read_bytes()
            cover_source_label = f"custom ({custom_cover.name})"
        else:
            cover_ext = ".svg"
            cover_bytes = extract_and_validate_cover_svg(raw_html, src)
            cover_source_label = "embedded SVG"

        cover_hash = sha256_short(cover_bytes)
        cover_rel_file = f"covers/{ep_id}{cover_ext}"
        (dist_dir / cover_rel_file).write_bytes(cover_bytes)

        # Inject bridge into episode HTML -> directory-index path dist/episodes/<id>/index.html
        built_html = inject_bridge(raw_html, head_snippet, body_js, src)
        built_bytes = built_html.encode("utf-8")
        ep_hash = sha256_short(built_bytes)

        ep_out_dir = dist_dir / "episodes" / ep_id
        ep_out_dir.mkdir(parents=True, exist_ok=True)
        (ep_out_dir / "index.html").write_bytes(built_bytes)

        catalog_entries.append(
            {
                "id": ep_id,
                "title": meta["title"],
                "category": meta["category"],
                "themeColor": meta["themeColor"],
                "order": meta["order"],
                "url": f"episodes/{ep_id}/?v={ep_hash}",
                "cover": f"{cover_rel_file}?v={cover_hash}",
                "sizeKb": round(len(built_bytes) / 1024, 1),
            }
        )
        print(
            f"  [OK] {ep_id:18s} | {meta['title']} | {len(built_bytes)/1024:.1f} KB | cover: {cover_source_label}"
        )

    # Deterministic ordering: explicit order, tie-broken by ASCII id
    catalog_entries.sort(key=lambda item: (item["order"], item["id"]))
    catalog_payload = {
        "app": "小问号科学屋",
        "shellHash": shell_hash,
        "count": len(catalog_entries),
        "episodes": catalog_entries,
    }
    catalog_json = json.dumps(catalog_payload, ensure_ascii=False, indent=2) + "\n"
    (dist_dir / "catalog.json").write_bytes(catalog_json.encode("utf-8"))

    print(f"\n[OK] Built dist/ cleanly: {len(catalog_entries)} episodes, shell-{shell_hash}")
    return 0


def main() -> int:
    configure_console()
    root_dir = Path(__file__).resolve().parent
    return build(root_dir)


if __name__ == "__main__":
    raise SystemExit(main())
