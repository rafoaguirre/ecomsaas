"""Exercise Alertmanager's local API and capture only synthetic webhooks."""
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import time
from urllib.error import URLError
from urllib.request import Request, urlopen


class Receiver(BaseHTTPRequestHandler):
    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if payload['receiver'] == 'fixture' and payload['commonLabels'] == labels:
            received.append(payload['status'])
        self.send_response(200)
        self.end_headers()


api = 'http://127.0.0.1:9093'
labels = {'alertname': 'OperationsSampleStale', 'severity': 'critical'}
received = []
with HTTPServer(('127.0.0.1', 9080), Receiver) as server:
    server.timeout = 1
    for _ in range(30):
        try:
            with urlopen(api + '/-/ready', timeout=1):
                break
        except URLError:
            time.sleep(0.5)
    else:
        raise RuntimeError('Fixture unavailable')

    now = datetime.now(timezone.utc)
    for index, (expected, delta) in enumerate([('firing', 120), ('resolved', -1)]):
        alert = dict(labels=labels, startsAt=(now - timedelta(minutes=1)).isoformat(),
                     endsAt=(now + timedelta(seconds=delta)).isoformat())
        request = Request(api + '/api/v2/alerts', json.dumps([alert]).encode(),
                          {'Content-Type': 'application/json'})
        with urlopen(request, timeout=3):
            pass
        deadline = time.monotonic() + 20
        while len(received) <= index and time.monotonic() < deadline:
            server.handle_request()
        if len(received) != index + 1 or received[index] != expected:
            raise RuntimeError('Expected one ' + expected + ' webhook')
