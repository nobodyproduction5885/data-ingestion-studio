"""Shared corpus verification. jsonschema is a test dependency, never CLI runtime."""
import hashlib
import json
import unittest
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource
from referencing.exceptions import Unresolvable
from nw_data_infusion.core import PROFILES, build_preview, canonicalize, identity_key, parse_input, sha256, stable_json

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "fixtures" / "conformance" / "v1"
MANIFEST = json.loads((FIXTURES / "manifest.json").read_text(encoding="utf-8"))
REQUIRED = {"schemas": {"valid"}, "canonical": {"canonical", "canonicalJson", "identityKey", "fingerprint"},
            "decisions": {"statuses"}, "registry": {"code"}}


def load_cases():
    if MANIFEST["version"] != 1:
        raise AssertionError("Unsupported conformance manifest version")
    actual = {path.name for path in FIXTURES.glob("*.json")} - {"manifest.json"}
    if actual != {entry["file"] for entry in MANIFEST["files"]}:
        raise AssertionError("Stale conformance file inventory")
    cases, ids, categories = [], set(), set()
    for entry in MANIFEST["files"]:
        category = entry["category"]
        if category not in REQUIRED or category in categories:
            raise AssertionError("Unknown or repeated conformance category")
        categories.add(category)
        content = (FIXTURES / entry["file"]).read_bytes()
        if hashlib.sha256(content).hexdigest() != entry["sha256"]:
            raise AssertionError(f"Stale conformance digest: {entry['file']}")
        group = json.loads(content)
        if [case["id"] for case in group] != entry["caseIds"]:
            raise AssertionError("Stale conformance case inventory")
        for case in group:
            if case["id"] in ids or not REQUIRED[category] <= case.get("expected", {}).keys():
                raise AssertionError(f"Missing expectations or duplicate ID: {case['id']}")
            if case["expected"].get("valid") is False and not {"code", "path"} <= case["expected"].keys():
                raise AssertionError(f"Missing failure expectations: {case['id']}")
            ids.add(case["id"])
            cases.append((category, case))
    if len(cases) != MANIFEST["caseCount"] or categories != REQUIRED.keys():
        raise AssertionError("Stale conformance count/categories")
    return cases


CASES = load_cases()
SCHEMAS = {}
for path in sorted((ROOT / "schemas").glob("*.schema.json")):
    document = json.loads(path.read_text(encoding="utf-8"))
    Draft202012Validator.check_schema(document)
    SCHEMAS[document["$id"]] = document
# No retrieve callback: unregistered references cannot access files or the network.
REGISTRY = Registry().with_resources((key, Resource.from_contents(value)) for key, value in SCHEMAS.items())
FORMATS = FormatChecker(formats=["date-time", "uri"])


def diagnostic(error):
    path = list(error.absolute_path)
    if error.validator == "required":
        path.append(next(key for key in error.validator_value if key not in error.instance))
    if error.validator == "additionalProperties":
        path.append(next(key for key in error.instance if key not in error.schema.get("properties", {})))
    pointer = "".join("/" + str(key).replace("~", "~0").replace("/", "~1") for key in path)
    return "schema_" + error.validator, pointer


class SharedConformanceTests(unittest.TestCase):
    def check_case(self, category, case):
        expected, value = case["expected"], case["input"]
        if category == "canonical":
            paths = case.get("unorderedPaths", PROFILES[case["profileId"]]["unordered_arrays"])
            result = canonicalize(value, unordered_arrays=set(paths))
            self.assertEqual(result, expected["canonical"])
            self.assertEqual(stable_json(result), expected["canonicalJson"])
            self.assertEqual(identity_key(result, case["profileId"]), expected["identityKey"])
            self.assertEqual(sha256(result), expected["fingerprint"])
        elif category == "schemas":
            validator = Draft202012Validator(SCHEMAS[case["schemaId"]], registry=REGISTRY, format_checker=FORMATS)
            self.assertEqual(validator.is_valid(value), expected["valid"])
            if not expected["valid"]:
                # Error ordering is engine-specific; confirm the shared diagnostic,
                # without claiming the CLI exposes a JSON Schema error API.
                self.assertTrue(any(diagnostic(error) == (expected["code"], expected["path"])
                                    for error in validator.iter_errors(value)), case["id"])
        elif category == "decisions":
            parsed = parse_input(json.dumps(value), case["profileId"], "json")
            preview = build_preview(parsed, case["profileId"])
            self.assertEqual([item["status"] for item in preview["decisions"]], expected["statuses"])
            codes = [issue["code"] for item in preview["decisions"] for issue in item["issues"]]
            for code in expected.get("codes", []):
                self.assertIn(code, codes)
        elif category == "registry":
            if "schemaId" in case:
                self.assertNotIn(case["schemaId"], SCHEMAS)
                self.assertEqual(expected["code"], "schema_unregistered")
            else:
                with self.assertRaises(Unresolvable):
                    REGISTRY.resolver().lookup(value["$ref"])
                self.assertEqual(expected["code"], "schema_reference_unregistered")
        else:
            self.fail(f"Unknown category {category}")

    def test_all_schemas_have_positive_and_negative_cases(self):
        for schema_id in SCHEMAS:
            self.assertTrue(any(category == "schemas" and case["schemaId"] == schema_id and case["expected"]["valid"] for category, case in CASES))
            self.assertTrue(any(category == "schemas" and case["schemaId"] == schema_id and not case["expected"]["valid"] for category, case in CASES))

    def test_parser_owned_envelope_and_jsonl(self):
        valid = next(case["input"] for category, case in CASES if case["id"] == "infusion-pack-valid")
        for field, value in (("schemaVersion", "2.0"), ("target", []), ("source", []), ("records", [])):
            with self.subTest(field=field), self.assertRaises(ValueError):
                parse_input(json.dumps({**valid, field: value}), "prompt-vault-prompt")
        data = valid["records"][0]["data"]
        parsed = parse_input(json.dumps(data) + "\n" + json.dumps(data), "prompt-vault-prompt")
        self.assertEqual(len(parsed["records"]), 2)
        self.assertEqual(parsed["target"]["app"], "app-prompt-vault")


def make_test(category, case):
    def test(self):
        self.check_case(category, case)
    return test


for category, case in CASES:
    setattr(SharedConformanceTests, "test_golden_" + category + "_" + case["id"].replace("-", "_"), make_test(category, case))
