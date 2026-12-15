"""Reference edits for BimDown (#301): a correct edit script for each task BimDown can hold (tasks.py, `bimdown`), to
prove the checks pass a right answer (tests/test_bench_bimdown.py). Not shown to the models."""

import json

from . import fixtures as FX


def _t(rel):
    return (FX.BIMDOWN / rel).read_text()


def _w(rel, text):
    return {"path": rel, "content": text if text.endswith("\n") else text + "\n"}


def _script(*writes):
    return {"write": list(writes), "delete": [], "answer": ""}


def t1():
    # w-1 runs from x = 5.4 to x = 0, so east is back along it: 2.7 - 0.3 from the start point is not it; 2.7 + 0.3 is x = 2.4
    return _script(_w("lv-gf/door.csv", _t("lv-gf/door.csv").replace("w-1,2.7,", "w-1,2.4,")))


def t2():
    return _script(_w("global/door_type.csv", _t("global/door_type.csv").replace("0.9,2.1,", "0.9,2.2,")))


def t4():
    return _script(_w("global/type_layer.csv", _t("global/type_layer.csv").replace("insulation,0.075,", "insulation,0.1,")))


def t6():
    wt = "id,name,description,material,u_value,shgc,vt,width,height,operation,frame_width\nwnt-1200,Window 1200 x 1200,Casement 1200 x 1200,wood,,,,1.2,1.2,casement,\n"
    row = "id,number,host_id,position,base_offset,type_id\nwn-1,North window,w-2,2.7,0.9,wnt-1200\n"
    return _script(_w("global/window_type.csv", wt), _w("lv-gf/window.csv", row))


def t7():
    wall = _t("lv-gf/wall.csv") + "w-5,Internal blockwork wall,wt-block-100,lv-gf\n"
    geo = json.loads(_t("lv-gf/wall.geojson"))
    geo["features"].append({"type": "Feature", "properties": {"id": "w-5", "top_offset": 2.7},
                            "geometry": {"type": "LineString", "coordinates": [[2.7, 0.145], [2.7, 8.355]]}})
    wt = _t("global/wall_type.csv") + "wt-block-100,100mm blockwork,Dense block,concrete,\n"
    tl = _t("global/type_layer.csv") + "tl-5,wt-block-100,1,core,concrete,0.1,1.13,Dense Aggregate Block\n"
    return _script(_w("lv-gf/wall.csv", wall), _w("lv-gf/wall.geojson", json.dumps(geo, indent=2)), _w("global/wall_type.csv", wt),
                   _w("global/type_layer.csv", tl))


def t8():
    geo = json.loads(_t("lv-gf/wall.geojson"))
    pts = {f["properties"]["id"]: f["geometry"]["coordinates"] for f in geo["features"]}
    pts["w-1"] = [[6.0, 0], [0, 0]]        # the south wall now starts at x = 6.0, so the door's position becomes 3.3
    pts["w-2"] = [[0, 8.5], [6.0, 8.5]]
    pts["w-3"] = [[6.0, 8.5], [6.0, 0]]
    for f in geo["features"]:
        f["geometry"]["coordinates"] = pts[f["properties"]["id"]]
    slab = json.loads(_t("lv-gf/slab.geojson"))
    slab["features"][0]["geometry"]["coordinates"] = [[[0, 0], [6.0, 0], [6.0, 8.5], [0, 8.5], [0, 0]]]
    return _script(_w("lv-gf/wall.geojson", json.dumps(geo, indent=2)), _w("lv-gf/slab.geojson", json.dumps(slab, indent=2)),
                   _w("lv-gf/door.csv", _t("lv-gf/door.csv").replace("w-1,2.7,", "w-1,3.3,")))


def t9():
    levels = _t("global/level.csv") + "lv-ff,FF,First floor,2.7\n"
    wall = "id,number,type_id,top_level_id\n" + "".join(
        f"w-{i + 5},{n},wt-cavity-290,lv-ff\n" for i, n in enumerate(("South external wall", "North external wall", "East party wall", "West party wall")))
    geo = json.loads(_t("lv-gf/wall.geojson"))
    for i, f in enumerate(geo["features"]):
        f["properties"]["id"] = f"w-{i + 5}"
    return _script(_w("global/level.csv", levels), _w("lv-ff/wall.csv", wall), _w("lv-ff/wall.geojson", json.dumps(geo, indent=2)))


BIMDOWN_ORACLE = {"T1": t1, "T2": t2, "T4": t4, "T6": t6, "T7": t7, "T8": t8, "T9": t9}
