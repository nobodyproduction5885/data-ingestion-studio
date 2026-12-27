from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import re
import unicodedata
from dataclasses import dataclass
from typing import Any, Iterable

JsonObject = dict[str, Any]

PROFILE_APPS = {
    "texas-species-reference": "app-identification-fish / future animal catalog",
    "prompt-vault-prompt": "app-prompt-vault",
    "true-false-assessment-question": "app-true-false-processor",
    "planner-template": "app-planner-aido / App-Planner-Buckets",
    "ontology-term": "Haive Lexicon / domain-vocabulary infusion engine",
    "knowledge-article": "app-knowledge-base",
}

PROFILES: dict[str, JsonObject] = {
    "texas-species-reference": {
        "version": "1.0",
        "record_type": "species",
        "identity_fields": ["scientificName"],
        "display_field": "commonName",
        "required_fields": ["scientificName", "commonName"],
        "allowed_fields": [
            "scientificName", "commonName", "alternateNames", "taxonomicKingdom", "taxonomicPhylum",
            "taxonomicClass", "taxonomicOrder", "taxonomicFamily", "habitatTags", "texasRegions",
            "description", "conservationStatus", "legalStatus", "externalIds",
        ],
        "unordered_arrays": ["alternateNames", "habitatTags", "texasRegions"],
        "min_usefulness": 55,
    },
    "prompt-vault-prompt": {
        "version": "1.0",
        "record_type": "prompt",
        "identity_fields": ["namespace", "slug"],
        "display_field": "title",
        "required_fields": ["namespace", "slug", "title", "body"],
        "allowed_fields": [
            "namespace", "slug", "title", "body", "category", "tags", "variables", "outputSchema",
            "examples", "notes", "semanticVersion",
        ],
        "unordered_arrays": ["tags"],
        "min_usefulness": 42,
    },
    "true-false-assessment-question": {
        "version": "1.0",
        "record_type": "assessment-question",
        "identity_fields": ["packId", "questionId"],
        "display_field": "prompt",
        "required_fields": ["packId", "questionId", "prompt", "primaryMeasureId", "truePoints", "falsePoints", "contributionRationale"],
        "allowed_fields": [
            "packId", "packVersion", "questionId", "prompt", "description", "primaryMeasureId",
            "secondaryMeasureIds", "truePoints", "falsePoints", "contributionRationale", "trueExplanation",
            "falseExplanation", "tags", "temporalClass", "cadenceDays", "limitations",
        ],
        "unordered_arrays": ["secondaryMeasureIds", "tags"],
        "min_usefulness": 58,
    },
    "planner-template": {
        "version": "1.0",
        "record_type": "planner-template",
        "identity_fields": ["namespace", "templateId"],
        "display_field": "title",
        "required_fields": ["namespace", "templateId", "title", "buckets", "tasks"],
        "allowed_fields": ["namespace", "templateId", "version", "title", "description", "buckets", "tasks", "labels", "defaultViews", "limitations"],
        "unordered_arrays": ["labels"],
        "min_usefulness": 48,
    },
    "ontology-term": {
        "version": "1.0",
        "record_type": "ontology-term",
        "identity_fields": ["namespace", "term"],
        "display_field": "term",
        "required_fields": ["namespace", "term", "definition"],
        "allowed_fields": ["namespace", "term", "aliases", "definition", "categories", "relationships", "language", "notes"],
        "unordered_arrays": ["aliases", "categories", "relationships"],
        "min_usefulness": 52,
    },
    "knowledge-article": {
        "version": "1.0",
        "record_type": "knowledge-article",
        "identity_fields": ["namespace", "slug"],
        "display_field": "title",
        "required_fields": ["namespace", "slug", "title", "content"],
        "allowed_fields": ["namespace", "slug", "title", "summary", "content", "tags", "section", "language", "sourceDigest", "limitations"],
        "unordered_arrays": ["tags"],
        "min_usefulness": 50,
    },
}

SENSITIVE_KEY = re.compile(r"(?:^|[_-])(password|secret|api[_-]?key|access[_-]?token|session|cookie|private[_-]?key|ssn|credit[_-]?card)(?:$|[_-])", re.I)
SENSITIVE_VALUE = re.compile(r"-----BEGIN .*PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bAKIA[0-9A-Z]{16}\b|\b(?:sk|pk|rk)-[A-Za-z0-9_-]{20,}\b")
EMAIL = re.compile(r"\b[A-Z0-9._%+-]+@(?!example\.(?:com|org|net)\b)[A-Z0-9.-]+\.[A-Z]{2,}\b", re.I)


@dataclass(frozen=True)
class Issue:
    code: str
    severity: str
    message: str
    path: str | None = None

    def as_dict(self) -> JsonObject:
        result: JsonObject = {"code": self.code, "severity": self.severity, "message": self.message}
        if self.path:
            result["path"] = self.path
        return result


def normalize_string(value: str) -> str:
    # ECMAScript whitespace, including BOM but excluding Python-only C0/NEL.
    whitespace = "\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
    normalized = unicodedata.normalize("NFKC", value)
    return re.sub(f"[{whitespace}]+", " ", normalized).strip(" ")


def canonicalize(value: Any, *, path: str = "", unordered_arrays: set[str] | None = None) -> Any:
    unordered_arrays = unordered_arrays or set()
    if isinstance(value, str):
        normalized = unicodedata.normalize("NFKC", value).replace("\r\n", "\n").replace("\r", "\n")
        return normalized if "\n" in normalized else normalize_string(normalized)
    if value is None or isinstance(value, (bool, int)):
        return value
    if isinstance(value, float):
        return value if value == value and abs(value) != float("inf") else None
    if isinstance(value, list):
        items = [canonicalize(item, path=f"{path}[{index}]", unordered_arrays=unordered_arrays) for index, item in enumerate(value)]
        if path not in unordered_arrays:
            return items
        unique = {stable_json(item): item for item in items}
        return [unique[key] for key in sorted(unique, key=_utf16_key)]
    if isinstance(value, dict):
        return {
            key: canonicalize(value[key], path=f"{path}.{key}" if path else key, unordered_arrays=unordered_arrays)
            for key in sorted(value)
        }
    return normalize_string(str(value))


def _utf16_key(value: str) -> bytes:
    return value.encode("utf-16-be", errors="surrogatepass")


def stable_json(value: Any) -> str:
    """Stable JSON for the shared JSON domain; keys use ECMAScript UTF-16 order."""
    if isinstance(value, dict):
        return "{" + ",".join(stable_json(key) + ":" + stable_json(value[key])
                              for key in sorted(value, key=_utf16_key)) + "}"
    if isinstance(value, list):
        return "[" + ",".join(stable_json(item) for item in value) + "]"
    if isinstance(value, float):
        if not math.isfinite(value):
            return "null"
        if value == 0:
            return "0"
        raw = repr(value).lower()
        if 1e-6 <= abs(value) < 1e21:
            from decimal import Decimal
            expanded = format(Decimal(raw), "f")
            return expanded.rstrip("0").rstrip(".") if "." in expanded else expanded
        if "e" in raw:
            mantissa, exponent = raw.split("e")
            return mantissa.removesuffix(".0") + "e" + ("+" if int(exponent) >= 0 else "-") + str(abs(int(exponent)))
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False)


def sha256(value: Any) -> str:
    material = value if isinstance(value, str) else stable_json(value)
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


def identity_value(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, list):
        return "|".join(sorted(filter(None, (identity_value(item) for item in value)), key=_utf16_key))
    if isinstance(value, dict):
        return stable_json(value).lower()
    text = normalize_string(stable_json(value) if isinstance(value, (bool, int, float)) else str(value)).lower()
    text = "".join(char if unicodedata.category(char)[0] in ("L", "N") or char in "._:+-" else "\x00" for char in text)
    text = re.sub("\x00+", "-", text)
    return text.strip("-")


def get_at_path(record: JsonObject, path: str) -> Any:
    value: Any = record
    for part in path.split("."):
        if not isinstance(value, dict):
            return None
        value = value.get(part)
    return value


def identity_key(record: JsonObject, profile_id: str) -> str:
    profile = PROFILES[profile_id]
    return f"{profile_id}::" + "::".join(identity_value(get_at_path(record, field)) for field in profile["identity_fields"])


def parse_input(text: str, profile_id: str, fmt: str = "auto") -> JsonObject:
    if len(text.encode("utf-8")) > 5_000_000:
        raise ValueError("input exceeds the 5 MB byte limit")
    text = text.strip()
    if not text:
        raise ValueError("input is empty")
    if profile_id not in PROFILES:
        raise ValueError(f"unknown profile: {profile_id}")
    if fmt == "auto":
        lines = [line for line in text.splitlines() if line.strip()]
        if len(lines) > 1 and all(line.strip().startswith("{") and line.strip().endswith("}") for line in lines):
            fmt = "jsonl"
        elif text.startswith("{") or text.startswith("["):
            fmt = "json"
        elif "," in text.splitlines()[0]:
            fmt = "csv"
        else:
            raise ValueError("could not auto-detect format; use json, jsonl, or csv")
    if fmt == "json":
        value = json.loads(text)
    elif fmt == "jsonl":
        value = [json.loads(line) for line in text.splitlines() if line.strip()]
    elif fmt == "csv":
        value = list(csv.DictReader(io.StringIO(text)))
    else:
        raise ValueError(f"unsupported Python CLI format: {fmt}")

    if isinstance(value, dict) and value.get("kind") == "nw.infusion-pack":
        validate_pack_envelope(value)
        return value
    records = value if isinstance(value, list) else [value]
    profile = PROFILES[profile_id]
    return {
        "kind": "nw.infusion-pack",
        "schemaVersion": "1.0",
        "target": {"app": PROFILE_APPS[profile_id], "profile": profile_id, "profileVersion": profile["version"]},
        "source": {"kind": "unknown", "verification": "unverified"},
        "records": [{"recordType": profile["record_type"], "data": item, "evidence": []} for item in records],
    }


def validate_pack_envelope(pack: JsonObject) -> None:
    """Owned envelope checks only; the stdlib CLI is not a JSON Schema engine."""
    if set(pack) != {"kind", "schemaVersion", "target", "source", "records"}:
        raise ValueError("pack fields do not match the v1 envelope")
    if pack["schemaVersion"] != "1.0":
        raise ValueError("unsupported pack schema version")
    target = pack["target"]
    if not isinstance(target, dict) or set(target) != {"app", "profile", "profileVersion"}:
        raise ValueError("invalid target structure")
    if any(not isinstance(v, str) or not v.strip() for v in target.values()):
        raise ValueError("invalid target value")
    source = pack["source"]
    if not isinstance(source, dict) or source.get("kind") not in {"llm", "official-dataset", "curated", "manual", "migration", "unknown"}:
        raise ValueError("invalid source structure")
    if not isinstance(pack["records"], list) or not 1 <= len(pack["records"]) <= 10_000:
        raise ValueError("invalid record count")
    for wrapper in pack["records"]:
        if not isinstance(wrapper, dict) or not isinstance(wrapper.get("data"), dict):
            raise ValueError("invalid record structure")


def scan_sensitive(value: Any, path: str = "data") -> list[Issue]:
    issues: list[Issue] = []
    if isinstance(value, dict):
        for key, child in value.items():
            child_path = f"{path}.{key}"
            if SENSITIVE_KEY.search(key):
                issues.append(Issue("sensitive_field_name", "error", f"field {key!r} is outside the generic infusion boundary", child_path))
            issues.extend(scan_sensitive(child, child_path))
    elif isinstance(value, list):
        for index, child in enumerate(value):
            issues.extend(scan_sensitive(child, f"{path}[{index}]"))
    elif isinstance(value, str):
        stripped = re.sub(r"\{\{[^}]+\}\}", "", value)
        if SENSITIVE_VALUE.search(stripped):
            issues.append(Issue("credential_like_value", "error", "credential-like content is not permitted", path))
        if EMAIL.search(stripped) and not path.lower().endswith((".url", ".sourceurl")):
            issues.append(Issue("email_address", "error", "personal email content is not permitted", path))
    return issues


def validate_record(record: JsonObject, profile_id: str) -> list[Issue]:
    profile = PROFILES[profile_id]
    issues: list[Issue] = []
    for field in profile["required_fields"]:
        value = record.get(field)
        if value is None or value == "" or value == [] or value == {}:
            issues.append(Issue("required_field_missing", "error", f"required field {field!r} is missing", f"data.{field}"))
    for field in profile["identity_fields"]:
        normalized = identity_value(get_at_path(record, field))
        if "::" in normalized:
            issues.append(Issue("identity_field_ambiguous_delimiter", "error", "reserved composite-key delimiter", f"data.{field}"))
        elif not normalized:
            issues.append(Issue("identity_field_normalizes_empty", "error", "empty canonical identity", f"data.{field}"))
    allowed = set(profile["allowed_fields"])
    for field in record:
        if field not in allowed:
            issues.append(Issue("unexpected_field", "error", f"field {field!r} is not allowed", f"data.{field}"))
    issues.extend(scan_sensitive(record))
    return issues


def field_diffs(existing: JsonObject | None, candidate: JsonObject, profile_id: str) -> list[JsonObject]:
    profile = PROFILES[profile_id]
    result: list[JsonObject] = []
    for field in profile["allowed_fields"]:
        left = None if existing is None else existing.get(field)
        right = candidate.get(field)
        if right in (None, "", [], {}):
            kind = "candidate_omits"
        elif left in (None, "", [], {}):
            kind = "add"
        elif stable_json(left) == stable_json(right):
            kind = "same"
        else:
            kind = "conflict"
        result.append({"field": field, "kind": kind, "existing": left, "candidate": right})
    return result


def usefulness(record: JsonObject, profile_id: str, status: str, evidence: list[JsonObject], issues: list[Issue], additions: int) -> JsonObject:
    profile = PROFILES[profile_id]
    required = profile["required_fields"]
    complete = sum(record.get(field) not in (None, "", [], {}) for field in required)
    completeness = min(30, round(23 * complete / max(len(required), 1) + min(len(record) - complete, 7)))
    novelty = 30 if status == "new" else min(28, 8 + additions * 5) if status == "enrich_existing" else 0
    strings = [value for value in record.values() if isinstance(value, str)]
    specificity = min(20, round(sum(min(len(value), 180) for value in strings) / max(len(strings), 1) / 9) + min(len(strings), 6)) if strings else 0
    provenance = min(15, len(evidence) * 5 + sum(bool(item.get("url") or item.get("provider") or item.get("sourceRecordId")) for item in evidence) * 3)
    structure = max(0, 5 - sum(issue.severity == "error" for issue in issues) * 4 - sum(issue.severity == "warning" for issue in issues))
    total = max(0, min(100, completeness + novelty + specificity + provenance + structure))
    return {"completeness": completeness, "novelty": novelty, "specificity": specificity, "provenance": provenance, "structure": structure, "total": total}


def _catalog_records(catalog: Any) -> list[JsonObject]:
    if catalog is None:
        return []
    if isinstance(catalog, dict):
        if isinstance(catalog.get("records"), list):
            return catalog["records"]
        if isinstance(catalog.get("catalog"), list):
            return catalog["catalog"]
    if isinstance(catalog, list):
        return catalog
    raise ValueError("catalog must be a list, catalog export, or workspace backup")


def build_preview(pack: JsonObject, profile_id: str, catalog: Any = None, workspace_revision: int = 0) -> JsonObject:
    profile = PROFILES[profile_id]
    existing_records = [record for record in _catalog_records(catalog) if record.get("profileId") == profile_id]
    by_identity = {record.get("identityKey"): record for record in existing_records}
    seen: dict[str, JsonObject] = {}
    decisions: list[JsonObject] = []
    supported = (pack.get("kind") == "nw.infusion-pack" and pack.get("schemaVersion") == "1.0"
                 and pack.get("target", {}).get("app") == PROFILE_APPS[profile_id]
                 and pack.get("target", {}).get("profile") == profile_id
                 and pack.get("target", {}).get("profileVersion") == profile["version"])

    for index, wrapper in enumerate(pack.get("records", [])):
        data = wrapper.get("data", wrapper)
        if not isinstance(data, dict):
            data = {"value": data}
        normalized = canonicalize(data, unordered_arrays=set(profile["unordered_arrays"]))
        key = identity_key(normalized, profile_id)
        fingerprint = sha256(normalized)
        evidence = wrapper.get("evidence") if isinstance(wrapper.get("evidence"), list) else []
        issues = validate_record(normalized, profile_id)
        issues.extend(scan_sensitive(evidence, "evidence"))
        issues.extend(scan_sensitive(pack.get("source", {}), "source"))
        existing = by_identity.get(key)
        status = "new"
        if not supported:
            status = "unsupported"
            issues.append(Issue("unsupported_pack_target", "error", "pack target does not match selected profile"))
        elif wrapper.get("operation") not in (None, "add", "enrich_missing_fields"):
            status = "unsupported"
            issues.append(Issue("operation_requires_adapter", "error", "operation is outside the generic path"))
        elif any(issue.severity == "error" for issue in issues):
            status = "invalid"
        elif key in seen:
            status = "exact_duplicate" if seen[key]["fingerprint"] == fingerprint else "conflict"
            issues.append(Issue("duplicate_within_pack" if status == "exact_duplicate" else "identity_conflict_within_pack", "info" if status == "exact_duplicate" else "error", "identity is repeated inside the pack"))
        elif existing:
            diffs = field_diffs(existing.get("data", {}), normalized, profile_id)
            adds = [diff for diff in diffs if diff["kind"] == "add"]
            conflicts = [diff for diff in diffs if diff["kind"] == "conflict"]
            if existing.get("fingerprint") == fingerprint or (not adds and not conflicts):
                status = "exact_duplicate"
            elif conflicts:
                status = "conflict"
            else:
                status = "enrich_existing"
        diffs = field_diffs(existing.get("data", {}) if existing else None, normalized, profile_id)
        score = usefulness(normalized, profile_id, status, evidence, issues, sum(diff["kind"] == "add" for diff in diffs))
        if status in {"new", "enrich_existing"} and score["total"] < profile["min_usefulness"]:
            status = "low_value"
            issues.append(Issue("below_usefulness_threshold", "warning", "candidate is below the profile usefulness threshold"))
        decision = {
            "candidateId": f"candidate_{index + 1}_{fingerprint[:12]}",
            "recordIndex": index,
            "status": status,
            "identityKey": key,
            "displayName": str(normalized.get(profile["display_field"]) or key),
            "normalizedData": normalized,
            "evidence": evidence,
            "fingerprint": fingerprint,
            "existingRecordId": existing.get("id") if existing else None,
            "diffs": diffs,
            "issues": [issue.as_dict() for issue in issues],
            "usefulness": score,
            "selected": status in {"new", "enrich_existing"},
        }
        decisions.append(decision)
        seen.setdefault(key, decision)

    counts = {status: sum(decision["status"] == status for decision in decisions) for status in ["new", "enrich_existing", "exact_duplicate", "probable_duplicate", "conflict", "invalid", "low_value", "unsupported"]}
    digest = sha256({
        "profileId": profile_id,
        "profileVersion": profile["version"],
        "workspaceRevision": workspace_revision,
        "source": pack.get("source", {}),
        "decisions": [{key: decision.get(key) for key in ["recordIndex", "identityKey", "fingerprint", "status", "existingRecordId"]} for decision in decisions],
    })
    return {
        "profileId": profile_id,
        "profileVersion": profile["version"],
        "workspaceRevision": workspace_revision,
        "digest": digest,
        "summary": {
            "total": len(decisions),
            "new": counts["new"],
            "enrichExisting": counts["enrich_existing"],
            "exactDuplicates": counts["exact_duplicate"],
            "probableDuplicates": counts["probable_duplicate"],
            "conflicts": counts["conflict"],
            "invalid": counts["invalid"],
            "lowValue": counts["low_value"],
            "unsupported": counts["unsupported"],
            "selected": sum(bool(decision["selected"]) for decision in decisions),
        },
        "decisions": decisions,
    }
