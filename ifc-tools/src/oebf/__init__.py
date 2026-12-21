

def importer_info() -> dict:
    """The name and version of this importer, recorded in the import report and the manifest."""
    from importlib.metadata import PackageNotFoundError, version
    try:
        v = version("oebf-ifc-tools")
    except PackageNotFoundError:   # run from a source tree that is not installed
        v = "unknown"
    return {"name": "oebf-ifc-tools", "version": v}
