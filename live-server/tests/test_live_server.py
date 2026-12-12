import json
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

import pytest

from live_server import PREFIX, make_handler, resolve


@pytest.fixture
def server(tmp_path):
    (tmp_path / 'model.json').write_text('{"elements": []}')
    (tmp_path / 'profiles').mkdir()
    (tmp_path / 'profiles' / 'p1.json').write_text('{"id": "p1"}')
    (tmp_path.parent / 'secret.txt').write_text('outside')
    srv = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(tmp_path))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{srv.server_address[1]}{PREFIX}', tmp_path
    srv.shutdown()


def call(url, method='GET', body=None, headers=None, full=False):
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req) as r:
            return (r.status, r.read(), r.headers) if full else (r.status, r.read())
    except urllib.error.HTTPError as e:
        return (e.code, e.read(), e.headers) if full else (e.code, e.read())


def test_reads_a_file(server):
    base, _ = server
    assert call(f'{base}/files/profiles/p1.json') == (200, b'{"id": "p1"}')


def test_missing_file_is_404(server):
    base, _ = server
    assert call(f'{base}/files/profiles/none.json')[0] == 404


def test_writes_a_file_creating_folders(server):
    base, root = server
    assert call(f'{base}/files/details/d1.json', 'PUT', b'{"id": "d1"}')[0] == 204
    assert json.loads((root / 'details' / 'd1.json').read_text()) == {'id': 'd1'}
    assert not list(root.rglob('*.tmp'))


def test_writes_svg_as_given(server):
    base, root = server
    assert call(f'{base}/files/profiles/p1.svg', 'PUT', b'<svg/>')[0] == 204
    assert (root / 'profiles' / 'p1.svg').read_text() == '<svg/>'


def test_refuses_json_that_does_not_parse(server):
    base, root = server
    assert call(f'{base}/files/model.json', 'PUT', b'{broken')[0] == 400
    assert (root / 'model.json').read_text() == '{"elements": []}'


def test_lists_a_folder_and_an_absent_one(server):
    base, _ = server
    assert call(f'{base}/list/profiles') == (200, b'["p1.json"]')
    assert call(f'{base}/list/junctions') == (200, b'[]')


def test_deletes_a_file(server):
    base, root = server
    assert call(f'{base}/files/profiles/p1.json', 'DELETE')[0] == 204
    assert not (root / 'profiles' / 'p1.json').exists()


@pytest.mark.parametrize('bad', ['../secret.txt', '%2e%2e/secret.txt', 'profiles/../../secret.txt', '.hidden', ''])
def test_nothing_outside_the_bundle(server, bad):
    base, _ = server
    assert call(f'{base}/files/{bad}')[0] in (400, 404)
    assert call(f'{base}/files/{bad}', 'PUT', b'x')[0] in (400, 404)


def test_resolve_keeps_paths_inside(tmp_path):
    assert resolve(tmp_path, 'a/b.json') == (tmp_path / 'a' / 'b.json').resolve()
    assert resolve(tmp_path, '../x') is None
    assert resolve(tmp_path, '/etc/passwd') == (tmp_path / 'etc' / 'passwd').resolve()   # leading slash is dropped, stays inside


def test_concurrent_writes_to_one_file_all_succeed_and_leave_one_whole_body(server):
    """#144: every writer has its own temporary file, so none is lost and the result is one of the bodies, whole."""
    base, root = server
    bodies = [json.dumps({'writer': i, 'pad': 'x' * (i * 500)}).encode() for i in range(8)]
    for _ in range(5):
        results = []
        threads = [threading.Thread(target=lambda b=b: results.append(call(f'{base}/files/model.json', 'PUT', b)[0])) for b in bodies]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        assert results == [204] * len(bodies)
        assert (root / 'model.json').read_bytes() in bodies
    assert not list(root.rglob('*.tmp'))


def test_responses_carry_nosniff_and_a_sandbox_csp(server):
    """#145: a stored SVG opened directly must not run script."""
    base, root = server
    (root / 'profiles' / 'p1.svg').write_text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    with urllib.request.urlopen(f'{base}/files/profiles/p1.svg') as r:
        assert r.headers['X-Content-Type-Options'] == 'nosniff'
        assert r.headers['Content-Security-Policy'].startswith('sandbox')


ALLOWED = 'https://architools.drawingtable.net'


@pytest.fixture
def cors_server(tmp_path):
    (tmp_path / 'model.json').write_text('{"elements": []}')
    srv = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(tmp_path, [ALLOWED + '/']))   # trailing slash is normalised
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    port = srv.server_address[1]
    yield f'http://127.0.0.1:{port}', f'127.0.0.1:{port}', tmp_path
    srv.shutdown()


def test_preflight_from_allowed_origin(cors_server):
    base, _, _ = cors_server
    code, _, h = call(f'{base}{PREFIX}/files/model.json', 'OPTIONS', headers={'Origin': ALLOWED}, full=True)
    assert code == 204
    assert h['Access-Control-Allow-Origin'] == ALLOWED
    assert h['Access-Control-Allow-Credentials'] == 'true'
    assert h['Access-Control-Allow-Methods'] == 'GET, HEAD, PUT, DELETE'
    assert h['Access-Control-Allow-Headers'] == 'Content-Type'
    assert h['Access-Control-Max-Age'] == '600'
    assert h['Vary'] == 'Origin'
    assert h['X-Content-Type-Options'] == 'nosniff'


def test_preflight_from_other_origin_is_refused(cors_server):
    base, _, _ = cors_server
    for headers in ({'Origin': 'https://evil.example'}, {}):
        code, body, h = call(f'{base}{PREFIX}/files/model.json', 'OPTIONS', headers=headers, full=True)
        assert code == 403
        assert body == b'bad origin'
        assert not [k for k in h.keys() if k.lower().startswith('access-control-')]


def test_get_from_allowed_origin_carries_cors_headers(cors_server):
    base, _, _ = cors_server
    _, _, h = call(f'{base}{PREFIX}/files/model.json', headers={'Origin': ALLOWED}, full=True)
    assert h['Access-Control-Allow-Origin'] == ALLOWED
    assert h['Access-Control-Allow-Credentials'] == 'true'
    assert h['Vary'] == 'Origin'


def test_get_from_other_origin_has_no_allow_origin(cors_server):
    base, _, _ = cors_server
    _, _, h = call(f'{base}{PREFIX}/files/model.json', headers={'Origin': 'https://evil.example'}, full=True)
    assert 'Access-Control-Allow-Origin' not in h
    assert h['Vary'] == 'Origin'


def test_put_and_delete_from_foreign_origin_are_refused(cors_server):
    base, _, root = cors_server
    h = {'Origin': 'https://evil.example'}
    assert call(f'{base}{PREFIX}/files/model.json', 'PUT', b'{"x": 1}', headers=h) == (403, b'bad origin')
    assert call(f'{base}{PREFIX}/files/model.json', 'DELETE', headers=h) == (403, b'bad origin')
    assert (root / 'model.json').read_text() == '{"elements": []}'


def test_put_from_allowed_origin_succeeds(cors_server):
    base, _, root = cors_server
    assert call(f'{base}{PREFIX}/files/model.json', 'PUT', b'{"x": 1}', headers={'Origin': ALLOWED})[0] == 204
    assert json.loads((root / 'model.json').read_text()) == {'x': 1}


def test_put_from_own_origin_succeeds(cors_server):
    base, host, root = cors_server
    assert call(f'{base}{PREFIX}/files/model.json', 'PUT', b'{"x": 2}', headers={'Origin': f'http://{host}'})[0] == 204
    assert json.loads((root / 'model.json').read_text()) == {'x': 2}


def test_put_without_origin_succeeds(cors_server):
    base, _, root = cors_server
    assert call(f'{base}{PREFIX}/files/model.json', 'PUT', b'{"x": 3}')[0] == 204
    assert json.loads((root / 'model.json').read_text()) == {'x': 3}

def test_allow_origin_trailing_slash_is_normalised(tmp_path):
    (tmp_path / 'model.json').write_text('{}')
    srv = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(tmp_path, ['https://a.example/', 'https://b.example']))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        url = f'http://127.0.0.1:{srv.server_address[1]}{PREFIX}/files/model.json'
        for origin in ('https://a.example', 'https://b.example'):
            _, _, h = call(url, headers={'Origin': origin}, full=True)
            assert h['Access-Control-Allow-Origin'] == origin
    finally:
        srv.shutdown()
