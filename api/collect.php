<?php
/**
 * เก็บข้อมูลผ่าน Wi-Fi ให้หน้า collect.html (ดู docs/WIFI.md หัวข้อ "เก็บข้อมูลผ่าน Wi-Fi")
 *
 * GET  api/collect.php?device=ID&after=N
 *      บรรทัดที่บอร์ดส่งต่อมาหลัง id N (ไม่เกิน 1000 บรรทัด) ใหม่สุดอยู่ท้าย
 *      after=-1 (หรือไม่ใส่) = ไม่เอาบรรทัดเก่า ตอบแค่ last_id ไว้เริ่มอ่านต่อ
 *      ทุกครั้งที่อ่าน = หน้าเก็บข้อมูลยังเปิดอยู่ (หยุดอ่าน 30 วินาที เซิร์ฟเวอร์บอกบอร์ดให้หยุดส่งค่าดิบ)
 * POST api/collect.php  {"device":ID,"collect":true|false}  ขอ/หยุดค่าดิบ
 *                       {"device":ID,"cmd":"z"}             ตั้งศูนย์ (บอร์ดได้รับตอน POST ครั้งถัดไป)
 *
 * ไม่ต้องใช้รหัสเหมือน devices.php (ใช้ในวง Wi-Fi ของเครื่องเซิร์ฟเวอร์เท่านั้น)
 */

require_once __DIR__ . '/db.php';

const C7_COLLECT_READ_MAX = 1000;
const C7_COLLECT_CMDS = ['z'];

$method = $_SERVER['REQUEST_METHOD'];
if ($method !== 'GET' && $method !== 'POST') c7_fail(405, 'Use GET or POST');

$cfg = c7_config();
$pdo = c7_pdo();

if ($method === 'POST') {
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) c7_fail(400, 'Body must be JSON');
    $deviceId = $body['device'] ?? null;
} else {
    $deviceId = $_GET['device'] ?? null;
}
$deviceId = filter_var($deviceId, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
if ($deviceId === false) c7_fail(400, 'device must be a positive number');

try {
    $dev = $pdo->prepare('SELECT id, last_seen_at, firmware FROM c7_devices WHERE id = ?');
    $dev->execute([$deviceId]);
    $device = $dev->fetch();
    if (!$device) c7_fail(404, 'No such device');

    if ($method === 'POST') {
        $fields = ['page_seen' => time()];
        if (array_key_exists('collect', $body)) {
            if (!is_bool($body['collect'])) c7_fail(400, 'collect must be true or false');
            $fields['want'] = $body['collect'] ? 1 : 0;
        }
        if (array_key_exists('cmd', $body)) {
            if (!in_array($body['cmd'], C7_COLLECT_CMDS, true)) c7_fail(400, 'cmd must be one of: ' . implode(', ', C7_COLLECT_CMDS));
            $fields['cmd'] = $body['cmd'];
        }
        if (count($fields) === 1) c7_fail(400, 'Send collect or cmd');
        c7_collect_set($pdo, $deviceId, $fields);
        c7_json(200, ['status' => 'ok', 'device_id' => $deviceId, 'collect' => c7_collect_wanted($pdo, $deviceId)]);
    }

    $after = filter_var($_GET['after'] ?? -1, FILTER_VALIDATE_INT, ['options' => ['min_range' => -1]]);
    if ($after === false) c7_fail(400, 'after must be a whole number >= -1');
    c7_collect_set($pdo, $deviceId, ['page_seen' => time()]);

    $lines = [];
    if ($after >= 0) {
        $limit = C7_COLLECT_READ_MAX;
        $stmt = $pdo->prepare("SELECT id, boot_id, rseq, received_ms, content FROM c7_raw_lines
                               WHERE device_id = ? AND id > ? ORDER BY id LIMIT {$limit}");
        $stmt->execute([$deviceId, $after]);
        foreach ($stmt->fetchAll() as $r) {
            $lines[] = ['id' => (int)$r['id'], 'boot_id' => (int)$r['boot_id'], 'n' => (int)$r['rseq'],
                        'ms' => (int)$r['received_ms'], 'text' => $r['content']];
        }
    }
    if ($lines) {
        $lastId = $lines[count($lines) - 1]['id'];
    } else {
        $max = $pdo->prepare('SELECT MAX(id) FROM c7_raw_lines WHERE device_id = ?');
        $max->execute([$deviceId]);
        $lastId = max($after, (int)$max->fetchColumn());
    }

    $seen = $device['last_seen_at'] === null ? null : strtotime($device['last_seen_at']);
    $ago = $seen === null ? null : max(0, time() - $seen);
    c7_json(200, [
        'status'      => 'ok',
        'device_id'   => $deviceId,
        'firmware'    => $device['firmware'],
        'online'      => $ago !== null && $ago <= (int)$cfg['online_seconds'],
        'seconds_ago' => $ago,
        'collect'     => c7_collect_wanted($pdo, $deviceId),
        'last_id'     => $lastId,
        'more'        => count($lines) === C7_COLLECT_READ_MAX,
        'lines'       => $lines,
    ]);
} catch (Throwable $e) {
    error_log('C7 collect: ' . $e->getMessage());
    c7_fail(500, 'Could not read or save');
}
