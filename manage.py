"""Local bootstrap and reproducible import commands; never publishes Railway."""
import argparse
import json
import secrets
import sys
import uuid
from pathlib import Path

from werkzeug.security import generate_password_hash

from app import activate_dataset, app, save_pdf, stage_dataset, valid_url
from services.store import audit, database, normalized_name, now


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    admin = sub.add_parser("bootstrap-admin")
    admin.add_argument("--username", default="admin")
    layer = sub.add_parser("import-layer")
    layer.add_argument("path")
    layer.add_argument("--layer")
    layer.add_argument("--activate", action="store_true")
    layer.add_argument("--accept-warnings", action="store_true")
    layer.add_argument("--reason", default="Importación local para revisión de la nueva capa")
    docs = sub.add_parser("import-documents")
    docs.add_argument("manifest")
    docs.add_argument("--publish-verified", action="store_true")
    sources = sub.add_parser("import-document-sources")
    sources.add_argument("path")
    notes = sub.add_parser("add-review-notes")
    notes.add_argument("path")
    args = parser.parse_args()
    instance = Path(app.config["DATA_DIR"])
    if args.command == "bootstrap-admin":
        with database(instance) as db:
            if db.execute("SELECT COUNT(*) FROM users").fetchone()[0]:
                print("Ya existe un administrador; no se modificó su acceso.")
                return
            password = secrets.token_urlsafe(24)
            uid = str(uuid.uuid4())
            db.execute("INSERT INTO users(id,username,password_hash,created_at) VALUES(?,?,?,?)", (uid, args.username, generate_password_hash(password), now()))
            audit(db, uid, "admin_bootstrapped")
        credentials = instance / "acceso-inicial.txt"
        credentials.write_text("Atlas de Jalisco · acceso local\nUsuario: " + args.username + "\nContraseña inicial: " + password + "\n\nAccede a /admin y cambia esta contraseña en el panel.\nEste archivo es privado, está excluido de Git y no lo sirve la aplicación.\n", encoding="utf-8")
        print("Administrador creado. Acceso inicial guardado en instance/acceso-inicial.txt (no se imprime en consola).")
    elif args.command == "import-layer":
        with app.app_context(), Path(args.path).open("rb") as stream:
            preview = stage_dataset(instance, stream, Path(args.path).name, layer=args.layer)
            if args.activate:
                activate_dataset(instance, preview["version_id"], None, args.reason, args.accept_warnings)
            print(json.dumps(preview, ensure_ascii=False, indent=2))
    elif args.command == "add-review-notes":
        from services.store import get_active
        active = get_active(instance)
        if not active:
            raise ValueError("Importa y activa primero una versión local.")
        notes = json.loads(Path(args.path).read_text(encoding="utf-8-sig"))
        if not isinstance(notes, list) or any(not isinstance(n, dict) or not n.get("code") or not n.get("message") for n in notes):
            raise ValueError("Se requiere una lista de observaciones identificadas por code y message.")
        validation = active["validation"]
        known = {n["code"] for n in validation["issues"]}
        for note in notes:
            if note["code"] not in known:
                validation["issues"].append(note)
                validation["warnings"].append(note["message"])
        validation["requires_review"] = True
        with database(instance) as db:
            db.execute("UPDATE datasets SET validation_json=?,status='local_review' WHERE id=?", (json.dumps(validation, ensure_ascii=False), active["id"]))
            audit(db, None, "cross_source_review_added", active["id"], {"codes": [n["code"] for n in notes]})
        print("Observaciones cruzadas añadidas solo a la versión local activa.")
    elif args.command == "import-document-sources":
        data = json.loads(Path(args.path).read_text(encoding="utf-8-sig"))
        (instance / "document-sources.json").write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        print("Matriz de fuentes documentales incorporada al panel de administración.")
    elif args.command == "import-documents":
        manifest_path = Path(args.manifest).resolve()
        manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
        entries = manifest if isinstance(manifest, list) else manifest.get("documents", manifest.get("files", []))
        result = {"imported": [], "skipped": []}
        for item in entries:
            name = item.get("anp_name", item.get("area_name", ""))
            with database(instance) as db:
                area = db.execute("SELECT id FROM areas WHERE normalized_name=?", (normalized_name(name),)).fetchone()
                if not area:
                    area = db.execute("SELECT area_id AS id FROM aliases WHERE normalized_name=?", (normalized_name(name),)).fetchone()
            if not area:
                result["skipped"].append({"name": name, "reason": "Sin coincidencia exacta ni alias explícito; requiere revisión."})
                continue
            url = item.get("source_url", item.get("url", ""))
            if url and not valid_url(url):
                result["skipped"].append({"name": name, "reason": "URL no válida"})
                continue
            title = item.get("title", "Documento")
            with database(instance) as db:
                existing = db.execute("SELECT id FROM documents WHERE area_id=? AND source_url=? AND title=?", (area["id"], url, title)).fetchone()
            if existing:
                continue
            kind = item.get("type", item.get("kind", "otro"))
            kind = "complementario" if kind == "aviso_publicacion" else kind
            if kind not in {"decreto", "programa_manejo", "plan_manejo", "etj", "reglamento", "complementario", "otro"}:
                kind = "otro"
            verified = bool(item.get("public_access_verified", item.get("public", False)))
            status = "published" if args.publish_verified and verified else "draft"
            file_name = original_name = ""
            local = item.get("local_path")
            if local:
                local = Path(local)
                if not local.is_absolute():
                    local = manifest_path.parent / local
                if local.is_file():
                    from werkzeug.datastructures import FileStorage
                    with app.app_context(), local.open("rb") as stream:
                        file_name, original_name = save_pdf(instance, FileStorage(stream=stream, filename=local.name))
            if not file_name and not url:
                result["skipped"].append({"name": name, "reason": "Sin archivo ni enlace"})
                continue
            did = str(uuid.uuid4())
            document_state = item.get("document_state", "unknown")
            if document_state not in {"published", "draft", "validation", "unknown"}:
                document_state = "unknown"
            with database(instance) as db:
                db.execute("INSERT INTO documents(id,area_id,title,kind,status,source_url,file_name,original_name,public_access_verified,publication_note,document_state,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", (did, area["id"], title, kind, status, url, file_name, original_name, int(verified), item.get("publication_note", "Fuente pública verificada; vigencia por revisar." if verified else "Fuente restringida; pendiente de revisión para publicación."), document_state, now(), now()))
                audit(db, None, "document_imported", did, {"source_manifest": manifest_path.name, "status": status})
            result["imported"].append({"id": did, "area": name, "title": title, "status": status})
        (instance / "document-import-report.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps({"imported": len(result["imported"]), "skipped": result["skipped"]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
