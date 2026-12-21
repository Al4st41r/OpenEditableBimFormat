from click.testing import CliRunner
from oebf.cli import cli


def test_cli_shows_help():
    runner = CliRunner()
    result = runner.invoke(cli, ["--help"])
    assert result.exit_code == 0
    assert "import" in result.output
    assert "export" in result.output


def test_mcp_help():
    result = CliRunner().invoke(cli, ["mcp", "--help"])
    assert result.exit_code == 0
    assert "MCP" in result.output


def test_mcp_without_node_exits_1_with_message_on_stderr(monkeypatch, tmp_path):
    import shutil
    monkeypatch.setattr(shutil, "which", lambda name: None)
    result = CliRunner().invoke(cli, ["mcp", str(tmp_path)])
    assert result.exit_code == 1
    assert "node is not on PATH" in result.stderr
    assert result.stdout == ""


def test_version_option_prints_package_version():
    from importlib.metadata import version
    result = CliRunner().invoke(cli, ["--version"])
    assert result.exit_code == 0
    assert version("oebf-ifc-tools") in result.output


def test_importer_info_names_package_and_version():
    from importlib.metadata import version
    from oebf import importer_info
    assert importer_info() == {"name": "oebf-ifc-tools", "version": version("oebf-ifc-tools")}


def test_manifest_and_report_record_the_importer(tmp_path):
    from oebf import importer_info
    from oebf.ifc_import_report import ImportReport
    from oebf.ifc_importer import _write_manifest
    import json
    _write_manifest(tmp_path, "P")
    assert json.loads((tmp_path / "manifest.json").read_text())["importer"] == importer_info()
    assert ImportReport("a.ifc").to_dict()["importer"] == importer_info()
