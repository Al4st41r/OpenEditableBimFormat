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
