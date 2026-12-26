"""Verify actual firing and resolution while an unrelated exception stays open."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import sys
import time
from unittest.mock import patch
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_collect_operations import IDENTITY, IMAGE, WORKER, ops, result, sample


def publish(directory, reviews):
    # Replace only the Docker boundary. Use the production validation, locking
    # and atomic textfile writes, with no access to a real worker or daemon.
    data = sample(attention=1, now=int(time.time()),
                  database={'paid_without_receipt': 1, 'payment_review': reviews})
    responses = [result(IDENTITY), result(data, 1), result(IDENTITY)]
    with patch.object(ops, 'docker', side_effect=responses):
        ops.collect(dict(WORKER_CONTAINER=WORKER, COMPOSE_PROJECT_NAME='fixture',
                         WORKER_IMAGE=IMAGE, METRICS_DIR=str(directory)))


def observed(reviews):
    query = ('ALERTS{alertname="OperationsExceptions",alertstate="firing"} '
             'and on (job, instance) (ecomsaas_operations_collection_success == 1) '
             f'and on (job, instance) (ecomsaas_operations_payment_review == {reviews})')
    try:
        with urlopen('http://127.0.0.1:9090/api/v1/query?' + urlencode({'query': query}),
                     timeout=2) as response:
            return len(json.load(response)['data']['result']) == 1
    except (URLError, TimeoutError):
        return False


class Receiver(BaseHTTPRequestHandler):
    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        self.server.received.append(payload)
        self.send_response(200)
        self.end_headers()


def exercise(server, directory):
    server.timeout = 1
    server.received = []
    fingerprint = None
    for reviews, expected in [(0, None), (1, 'firing'), (0, 'resolved')]:
        publish(directory, reviews)
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            if observed(reviews) and (not expected or server.received):
                break
            server.handle_request()
        else:
            raise RuntimeError(f'Timed out waiting for {expected or "baseline"}')

        if not expected and not server.received:
            continue
        if len(server.received) != 1:
            raise RuntimeError('Unexpected webhook count')
        payload = server.received.pop()
        alert, = payload['alerts']
        labels = alert['labels']
        if (payload['receiver'] != 'fixture' or payload['status'] != expected
                or alert['status'] != expected or labels['alertname'] != 'OperationsPaymentReview'
                or labels['severity'] != 'critical' or labels['source'] != 'database'
                or labels['job'] != 'ecomsaas-operations'):
            raise RuntimeError('Unexpected review notification')
        if fingerprint is not None and alert['fingerprint'] != fingerprint:
            raise RuntimeError('Resolution did not match the firing alert')
        fingerprint = alert['fingerprint']
        print(f'Confirmed payment review {expected} with standing attention')


if __name__ == '__main__':
    with HTTPServer(('127.0.0.1', 9080), Receiver) as receiver:
        exercise(receiver, Path('/metrics'))
