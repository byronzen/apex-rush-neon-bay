"""Verifies asset-license-manifest.json covers 100% of public/assets/ and passes V3.0 schema + GLB/KTX2/Audio rules."""
import json
import hashlib
import math
import os
import struct

PROJECT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS_DIR = os.path.join(PROJECT, "public", "assets")
MANIFEST = os.path.join(PROJECT, "asset-license-manifest.json")

REQUIRED_FIELDS = {"id", "path", "kind", "source", "license", "ai_disclosure", "attribution", "optimized", "technical_checks_passed"}
VALID_KINDS = {"2d-sprite", "3d-glb", "texture", "audio", "ui"}
VALID_LICENSES = {"CC0", "CC-BY-4.0", "AI-generated", "Proprietary"}
DRIVERS = ("linyu", "susa", "luchen", "aye", "xiaoman")
PROPS = ("barrier_panel", "tyre_wall", "container", "cone", "street_lamp")
KITS = (
    "hammer_head", "hammer_gantry", "flame_emitter", "laser_turret", "fireball_core",
    "pickup_arch", "guardrail_module", "building_module", "bridge_pylon",
    "coaster_tower", "lantern_mast", "fire_ring", "monolith_beacon", "podium_stage",
)
TEXTURES = (
    "pbr_industrial_albedo.ktx2", "pbr_industrial_normal.ktx2", "pbr_industrial_orm.ktx2",
    "vfx_fire_turbulence.ktx2", "vfx_water_spray.ktx2",
)
UI_FILES = ("commentator_akai.webp", "commentator_xiaoli.webp")
MOUNTS = (
    "Wheel_FL", "Wheel_FR", "Wheel_RL", "Wheel_RR", "Hydrofoil_L", "Hydrofoil_R",
    "Exhaust_L", "Exhaust_R", "Headlight_L", "Headlight_R", "HullBar_Mount",
)
KTX2_MAGIC = b"\xabKTX 20\xbb\r\n\x1a\n"
TEXTURE_LIMIT = 160 * 1024 * 1024  # V3.0 approved High-tier decoded KTX2 RGBA budget (160 MiB)


def parse_glb(path):
    with open(path, "rb") as f:
        magic, ver, total = struct.unpack("<4sII", f.read(12))
        assert magic == b"glTF" and ver == 2, f"Bad GLB header: {path}"
        assert total == os.path.getsize(path), f"Invalid GLB length: {path}"
        clen, ctype = struct.unpack("<II", f.read(8))
        assert ctype == 0x4E4F534A, f"Missing JSON chunk: {path}"
        doc = json.loads(f.read(clen).decode("utf-8"))
        blen, btype = struct.unpack("<II", f.read(8))
        assert btype == 0x004E4942 and 28 + clen + blen == total, f"Bad BIN chunk: {path}"
        binary = f.read(blen)
    assert len(doc["buffers"]) == 1 and "uri" not in doc["buffers"][0], f"External buffer: {path}"
    for view in doc["bufferViews"]:
        start = view.get("byteOffset", 0)
        assert view["buffer"] == 0 and 0 <= start < blen and start + view["byteLength"] <= blen, (
            f"Invalid buffer view: {path}"
        )
    return doc, binary


def read_view(doc, binary, index):
    view = doc["bufferViews"][index]
    start = view.get("byteOffset", 0)
    return binary[start:start + view["byteLength"]]


def ktx2_decoded_bytes(payload, label):
    assert len(payload) >= 80 and payload.startswith(KTX2_MAGIC), f"Invalid KTX2: {label}"
    width, height, depth, layers, faces, levels = struct.unpack_from("<6I", payload, 20)
    assert width > 0 and height > 0 and not depth and layers <= 1 and faces == 1 and levels > 0, (
        f"Unexpected KTX2 layout: {label}"
    )
    assert 80 + 24 * levels <= len(payload), f"Incomplete KTX2 level index: {label}"
    total = 0
    for level in range(levels):
        offset, length, _ = struct.unpack_from("<3Q", payload, 80 + 24 * level)
        assert length > 0 and offset + length <= len(payload), f"Invalid KTX2 level: {label}"
        total += max(1, width >> level) * max(1, height >> level) * 4
    return total


def verify_model(path):
    doc, binary = parse_glb(path)
    base = os.path.basename(path)
    for mesh in doc["meshes"]:
        for primitive in mesh["primitives"]:
            draco = primitive.get("extensions", {}).get("KHR_draco_mesh_compression")
            assert draco and read_view(doc, binary, draco["bufferView"]).startswith(b"DRACO"), (
                f"Missing Draco payload: {base}"
            )
    nodes = {node.get("name", "") for node in doc.get("nodes", [])}
    images = doc.get("images", [])
    texture_bytes = 0
    signature = None
    if base.startswith(("car_", "racer_")):
        assert len(images) == 3 and all(image.get("mimeType") == "image/ktx2" for image in images), (
            f"Expected three KTX2 images: {base}"
        )
    for image in images:
        assert "uri" not in image and "bufferView" in image, f"Non-embedded image: {base}"
        payload = read_view(doc, binary, image["bufferView"])
        if image.get("mimeType") == "image/ktx2":
            texture_bytes += ktx2_decoded_bytes(payload, base)
        else:
            assert image.get("mimeType") == "image/webp" and payload[:4] == b"RIFF" and payload[8:12] == b"WEBP", (
                f"Invalid prop image: {base}"
            )
    if base.startswith("car_"):
        assert set(MOUNTS) <= nodes, f"{base} missing mounts: {set(MOUNTS) - nodes}"
    if base.startswith("racer_"):
        animations = {animation["name"]: animation for animation in doc.get("animations", [])}
        req_clips = {"Idle", "Victory", "Victory_2nd", "Victory_3rd"}
        assert doc.get("skins") and req_clips <= animations.keys(), f"Missing racer rig or clips: {base} -> {sorted(animations.keys())}"
        victory = hashlib.sha256()
        for sampler in animations["Victory"]["samplers"]:
            accessor = doc["accessors"][sampler["output"]]
            victory.update(read_view(doc, binary, accessor["bufferView"]))
        signature = victory.hexdigest()
    return texture_bytes, signature


def verify_audio(registered):
    with open(os.path.join(ASSETS_DIR, "audio", "sounds.json"), encoding="utf-8") as f:
        data = json.load(f)
    sounds = data["sounds"]
    assert len(sounds) == 82 and data["sample_rate"] == 48000, f"Expected 82 normalized 48 kHz cues, got {len(sounds)}"
    assert "sfx/sfx_thunder" in sounds and "sfx/sfx_pit_weld" not in sounds and "voice/voice_pit_repair" not in sounds, (
        "Retired pit audio must stay removed and sfx_thunder present"
    )
    for driver in DRIVERS:
        for prefix in ("voice_win_", "voice_rank2_", "voice_rank3_"):
            assert f"voice/{prefix}{driver}" in sounds, f"Missing racer speech: voice/{prefix}{driver}"
    comm_clips = [k for k in sounds if k.startswith("voice/comm_")]
    assert len(comm_clips) == 52, f"Expected 52 duo commentary clips (26 pairs), got {len(comm_clips)}"
    for name, cue in sounds.items():
        assert set(cue["files"]) == {"mp3", "ogg"} and math.isfinite(cue["gain"]) and cue["gain"] > 0, (
            f"Invalid audio formats or gain: {name}"
        )
        for fmt, filename in cue["files"].items():
            assert filename == f"{name}.{fmt}" and "public/assets/audio/" + filename in registered, name
            levels = cue["levels"][fmt]
            assert levels["loudness_method"] == "BS.1770" and levels["true_peak_dbtp"] <= -1, (
                f"Unexpected loudness metadata: {filename}"
            )


def main():
    with open(MANIFEST, "r", encoding="utf-8") as f:
        data = json.load(f)
    assert data.get("schema_version") == 1, "schema_version must be 1"
    assets = data.get("assets", [])
    assert isinstance(assets, list) and assets, "assets list empty"

    ids = set()
    manifest_paths = set()
    models = set()
    textures = set()
    ui_files = set()
    celebrations = set()
    texture_bytes = 0
    for a in assets:
        assert set(a.keys()) == REQUIRED_FIELDS, f"Field mismatch on {a.get('id')}"
        assert a["id"] not in ids, f"Duplicate id {a['id']}"
        ids.add(a["id"])
        assert a["kind"] in VALID_KINDS, f"Invalid kind {a['kind']}"
        assert a["license"] in VALID_LICENSES, f"Invalid license {a['license']}"
        if a["license"] == "AI-generated":
            assert a["ai_disclosure"] is True, f"AI-generated must disclose: {a['id']}"
        if a["license"] == "CC-BY-4.0":
            assert a["attribution"].strip(), f"CC-BY-4.0 needs attribution: {a['id']}"
        abs_p = os.path.join(PROJECT, a["path"])
        assert os.path.isfile(abs_p), f"Missing shipped file: {a['path']}"
        manifest_paths.add(a["path"])

        if a["path"].endswith(".glb"):
            models.add(os.path.basename(abs_p))
            model_texture_bytes, celebration = verify_model(abs_p)
            texture_bytes += model_texture_bytes
            if celebration:
                celebrations.add(celebration)
        elif a["path"].endswith(".ktx2"):
            textures.add(os.path.basename(abs_p))
            with open(abs_p, "rb") as kf:
                texture_bytes += ktx2_decoded_bytes(kf.read(), os.path.basename(abs_p))
        elif a["path"].endswith(".webp"):
            ui_files.add(os.path.basename(abs_p))
            with open(abs_p, "rb") as wf:
                hdr = wf.read(12)
                assert hdr[:4] == b"RIFF" and hdr[8:12] == b"WEBP", f"Invalid WebP: {a['path']}"

    disk_paths = set()
    for root, _, files in os.walk(ASSETS_DIR):
        for fn in files:
            disk_paths.add(os.path.relpath(os.path.join(root, fn), PROJECT).replace("\\", "/"))

    uncovered = sorted(disk_paths - manifest_paths)
    assert not uncovered, f"Unregistered files in public/assets: {uncovered}"
    expected_models = {f"{kind}_{name}.glb" for kind in ("car", "racer") for name in DRIVERS}
    expected_models.update(f"prop_{name}.glb" for name in PROPS)
    expected_models.update(f"kit_{name}.glb" for name in KITS)
    assert models == expected_models and len(celebrations) == 5, (
        f"Expected 29 models and five distinct Victory clips, got {len(models)} models"
    )
    assert textures == set(TEXTURES), f"Unexpected texture set: {sorted(textures)}"
    assert ui_files == set(UI_FILES), f"Unexpected UI portrait set: {sorted(ui_files)}"
    assert texture_bytes <= TEXTURE_LIMIT, f"Decoded KTX2 texture budget exceeded: {texture_bytes / 1024**2:.2f} MiB > 160 MiB"
    verify_audio(manifest_paths)
    print(f"PASS manifest & V3.0 integrity: {len(assets)} registered shipped assets, 100% coverage, 0 P0.")
    print(f"PASS KTX2 raw RGBA estimate: {texture_bytes / 1024**2:.2f} MiB / 160.00 MiB; 82 BS.1770 cues (52 duo comm + 15 rank speeches); 29 Draco GLBs; 5 KTX2 textures; 2 WebP portraits.")


if __name__ == "__main__":
    main()
