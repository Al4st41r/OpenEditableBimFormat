"""Georeferencing: IfcMapConversion, IfcProjectedCRS and the IfcSite reference point <-> model.json `georeference`.

Rules (the browser port follows the same ones; see the guide's 'Georeferencing' section):
- IFC4 / IFC4X3: the first IfcMapConversion whose SourceCRS is an IfcGeometricRepresentationContext (the 'Model' one
  preferred) and whose TargetCRS is an IfcCoordinateReferenceSystem. IFC2X3 (and IFC4 with no IfcMapConversion):
  the property sets ePSet_MapConversion and ePSet_ProjectedCRS on the IfcSite, or the IfcProject.
- With a MapUnit, eastings, northings and height stay in that unit and the oebf scale is Scale / u (u = metres per
  project length unit). Without one the map unit is the project unit: the values are converted to metres.
"""
import math
import warnings

import ifcopenshell
import ifcopenshell.util.unit

_PREFIXES = ("", "EXA", "PETA", "TERA", "GIGA", "MEGA", "KILO", "HECTO", "DECA", "DECI", "CENTI", "MILLI", "MICRO",
             "NANO", "PICO", "FEMTO", "ATTO")
_SI_LENGTH = {p + "METRE" for p in _PREFIXES}
_CRS_TEXT = (("name", "Name"), ("description", "Description"), ("geodetic_datum", "GeodeticDatum"),
             ("vertical_datum", "VerticalDatum"), ("map_projection", "MapProjection"), ("map_zone", "MapZone"))


def _attr(entity, name):
    try:
        return getattr(entity, name)
    except Exception:
        return None


def _unit_name(unit) -> str | None:
    """The name of an IfcNamedUnit: an IfcSIUnit's prefix and name, an IfcConversionBasedUnit's Name."""
    if unit is None or not hasattr(unit, "is_a"):
        return None
    if unit.is_a("IfcSIUnit"):
        return f"{unit.Prefix or ''}{unit.Name}"
    name = _attr(unit, "Name")
    return str(name) if name else None


def _label_unit(label) -> str:
    text = str(label).strip()
    return text.upper() if text.upper() in _SI_LENGTH else text


def _round(value, places):
    return round(float(value), places)


def _property_sets(owner) -> dict:
    """{pset name: {property name: raw value or entity}} for the property sets defined on `owner` (IFC2X3 and IFC4)."""
    out = {}
    for rel in _attr(owner, "IsDefinedBy") or ():
        if not rel.is_a("IfcRelDefinesByProperties"):
            continue
        pset = rel.RelatingPropertyDefinition
        if not pset.is_a("IfcPropertySet"):
            continue
        props = {}
        for prop in pset.HasProperties or ():
            if prop.is_a("IfcPropertySingleValue"):
                v = prop.NominalValue
                props[prop.Name] = v.wrappedValue if v is not None else None
            elif prop.is_a("IfcPropertyReferenceValue"):
                props[prop.Name] = prop.PropertyReference
        out[pset.Name] = props
    return out


def _num(value):
    try:
        return None if value is None or isinstance(value, bool) else float(value)
    except (TypeError, ValueError):
        return None


def _pset_source(model):
    """(map conversion props, CRS props) from ePSets on the first IfcSite that has them, else the IfcProject."""
    owners = list(model.by_type("IfcSite")) + list(model.by_type("IfcProject"))
    for owner in owners:
        psets = _property_sets(owner)
        if "ePSet_MapConversion" in psets or "ePSet_ProjectedCRS" in psets:
            return psets.get("ePSet_MapConversion"), psets.get("ePSet_ProjectedCRS")
    return None, None


def _map_unit_name(value) -> str | None:
    if value is None:
        return None
    if hasattr(value, "is_a"):
        return _unit_name(value)
    return _label_unit(value) if str(value).strip() else None


def _find_map_conversion(model):
    best = None
    for conv in model.by_type("IfcMapConversion"):
        source, target = _attr(conv, "SourceCRS"), _attr(conv, "TargetCRS")
        if source is None or not source.is_a("IfcGeometricRepresentationContext"):
            continue
        if target is None or not target.is_a("IfcCoordinateReferenceSystem"):
            continue
        if _attr(source, "ContextType") == "Model" and not source.is_a("IfcGeometricRepresentationSubContext"):
            return conv
        best = best or conv
    return best


def angle_to_degrees(angle) -> float | None:
    """IfcCompoundPlaneAngleMeasure (degrees, minutes, seconds[, millionths of a second]) as decimal degrees."""
    if not angle:
        return None
    parts = [float(p) for p in angle] + [0.0] * (4 - len(angle))
    d, m, s, u = parts[:4]
    sign = -1.0 if next((p for p in (d, m, s, u) if p != 0), 0) < 0 else 1.0
    return round(sign * (abs(d) + abs(m) / 60 + abs(s) / 3600 + abs(u) / 3.6e9), 9)


def degrees_to_angle(degrees: float) -> list:
    """Decimal degrees as [degrees, minutes, seconds, millionths], the same sign on every non-zero part."""
    sign = -1 if degrees < 0 else 1
    total = round(abs(degrees) * 3.6e9)
    d, rest = divmod(total, 3_600_000_000)
    m, rest = divmod(rest, 60_000_000)
    s, u = divmod(rest, 1_000_000)
    return [sign * d, sign * m, sign * s, sign * u]


def _read_site(model, u) -> dict | None:
    for site in model.by_type("IfcSite"):
        lat, lon = angle_to_degrees(_attr(site, "RefLatitude")), angle_to_degrees(_attr(site, "RefLongitude"))
        if lat is None and lon is None:
            continue
        out = {}
        if lat is not None:
            out["latitude_deg"] = lat
        if lon is not None:
            out["longitude_deg"] = lon
        elevation = _num(_attr(site, "RefElevation"))
        if elevation is not None:
            out["elevation_m"] = _round(elevation * u, 6)
        return out
    return None


def read_georeference(model) -> dict | None:
    """The `georeference` block for model.json from an IFC file, or None when the file holds none."""
    try:
        u = float(ifcopenshell.util.unit.calculate_unit_scale(model)) or 1.0
    except Exception:
        u = 1.0
    crs_vals, conv_vals, map_unit = {}, None, None   # conv_vals: eastings, northings, height, abscissa, ordinate, scale

    conv = _find_map_conversion(model) if model.schema != "IFC2X3" else None
    if conv is not None:
        target = conv.TargetCRS
        for key, attr in _CRS_TEXT:
            if text := _attr(target, attr):
                crs_vals[key] = str(text)
        map_unit = _unit_name(_attr(target, "MapUnit"))
        conv_vals = {"e": _num(conv.Eastings), "n": _num(conv.Northings), "h": _num(conv.OrthogonalHeight),
                     "a": _num(_attr(conv, "XAxisAbscissa")), "o": _num(_attr(conv, "XAxisOrdinate")),
                     "s": _num(_attr(conv, "Scale"))}
    else:
        mc, crs = _pset_source(model)
        if crs:
            for key, attr in _CRS_TEXT:
                if crs.get(attr) not in (None, ""):
                    crs_vals[key] = str(crs[attr])
            map_unit = _map_unit_name(crs.get("MapUnit"))
        if mc and (_num(mc.get("Eastings")) is not None or _num(mc.get("Northings")) is not None):
            conv_vals = {"e": _num(mc.get("Eastings")), "n": _num(mc.get("Northings")),
                         "h": _num(mc.get("OrthogonalHeight")), "a": _num(mc.get("XAxisAbscissa")),
                         "o": _num(mc.get("XAxisOrdinate")), "s": _num(mc.get("Scale"))}

    result = {}
    if crs_vals.get("name"):   # the schema requires a name; a CRS without one is left out (as the browser does)
        result["projected_crs"] = {**crs_vals, "map_unit": map_unit or "METRE"}
    if conv_vals:
        e, n, h = (conv_vals[k] or 0.0 for k in ("e", "n", "h"))
        scale = conv_vals["s"] if conv_vals["s"] is not None else 1.0
        if map_unit:
            scale = scale / u
        else:
            e, n, h = e * u, n * u, h * u
        result["map_conversion"] = {
            "eastings": _round(e, 6), "northings": _round(n, 6), "orthogonal_height": _round(h, 6),
            "x_axis_abscissa": 1 if conv_vals["a"] is None else conv_vals["a"],
            "x_axis_ordinate": 0 if conv_vals["o"] is None else conv_vals["o"],
            "scale": _round(scale, 12),
        }
    site = _read_site(model, u)
    if site:
        result["site"] = site
    return result or None


def _si_length(name) -> tuple[str | None, str] | None:
    """(prefix, 'METRE') for an SI length unit name such as 'MILLIMETRE', else None."""
    text = str(name or "METRE").strip().upper()
    if text in _SI_LENGTH:
        return (text[:-5] or None), "METRE"
    return None


def write_georeference(ifc, georef, body_context, site) -> None:
    """Write IfcProjectedCRS, IfcMapConversion and the site's reference point for a `georeference` block. The file is
    in metres, so the oebf scale is the IfcMapConversion Scale. `body_context` is the Body subcontext; the conversion
    refers to its parent 'Model' context."""
    if not georef:
        return
    conv = georef.get("map_conversion")
    crs_in = georef.get("projected_crs")
    name = crs_in.get("name") if isinstance(crs_in, dict) else None
    if conv and not (isinstance(name, str) and name):   # TargetCRS is mandatory, and a made-up name reads back as real
        warnings.warn("georeference has a map_conversion but no projected_crs name; no IfcMapConversion is written")
    elif conv and math.hypot(conv.get("x_axis_abscissa", 1), conv.get("x_axis_ordinate", 0)) == 0:
        warnings.warn("georeference map_conversion has a zero-length x axis; no IfcMapConversion is written")
    elif conv:
        source = getattr(body_context, "ParentContext", None) or body_context
        unit = None
        si = _si_length(crs_in.get("map_unit"))
        if si:
            unit = ifc.create_entity("IfcSIUnit", UnitType="LENGTHUNIT", Prefix=si[0], Name=si[1])
        else:
            warnings.warn(f"georeference map_unit {crs_in.get('map_unit')!r} is not an SI length unit; "
                          "the IfcProjectedCRS is written without a MapUnit")
        crs = ifc.create_entity(
            "IfcProjectedCRS", Name=name, Description=crs_in.get("description"),
            GeodeticDatum=crs_in.get("geodetic_datum"), VerticalDatum=crs_in.get("vertical_datum"),
            MapProjection=crs_in.get("map_projection"), MapZone=crs_in.get("map_zone"), MapUnit=unit)
        ifc.create_entity(
            "IfcMapConversion", SourceCRS=source, TargetCRS=crs, Eastings=float(conv["eastings"]),
            Northings=float(conv["northings"]), OrthogonalHeight=float(conv["orthogonal_height"]),
            XAxisAbscissa=float(conv.get("x_axis_abscissa", 1)), XAxisOrdinate=float(conv.get("x_axis_ordinate", 0)),
            Scale=float(conv.get("scale", 1)))
    elif crs_in:
        warnings.warn("georeference has a projected_crs but no map_conversion; nothing is written for it")
    s = (georef.get("site") or {}) if site is not None else {}   # no IfcSite (#326): the conversion only
    if s.get("latitude_deg") is not None:
        site.RefLatitude = degrees_to_angle(float(s["latitude_deg"]))
    if s.get("longitude_deg") is not None:
        site.RefLongitude = degrees_to_angle(float(s["longitude_deg"]))
    if s.get("elevation_m") is not None:
        site.RefElevation = float(s["elevation_m"])


def local_to_map(georef: dict, x: float, y: float, z: float = 0.0) -> tuple[float, float, float]:
    """Map E, N, H (in map units) of a local point (metres)."""
    c = georef["map_conversion"]
    a, o = c.get("x_axis_abscissa", 1), c.get("x_axis_ordinate", 0)
    length = math.hypot(a, o) or 1.0
    a, o = a / length, o / length
    s = c.get("scale", 1)
    return (c["eastings"] + s * (a * x - o * y), c["northings"] + s * (o * x + a * y),
            c["orthogonal_height"] + s * z)
