/* Data collection page: raw 50 Hz stream of both ears + C7, live charts, guided postures, CSV download. */
(function () {
    'use strict';
    const C7 = window.C7, K = C7.Collect;
    const $ = (id) => document.getElementById(id);
    const demo = new URLSearchParams(location.search).has('demo');
    const device = new C7.Device();
    const CHIP = { idle: 'ยังไม่เชื่อมต่อ', connecting: 'กำลังเชื่อมต่อ', waiting: 'รอข้อมูล', live: 'รับข้อมูลอยู่', stale: 'สัญญาณขาด', error: 'ผิดพลาด' };
    const WINDOW_MS = 10000;
    const STORE = 'c7.collect.';

    /* ---------- small storage helpers (per-viewer conveniences only) ---------- */
    const load = (k, d) => { try { const v = localStorage.getItem(STORE + k); return v === null ? d : v; } catch (e) { return d; } };
    const save = (k, v) => { try { localStorage.setItem(STORE + k, v); } catch (e) { /* private mode */ } };

    /* ---------- state ---------- */
    const st = {
        header: null, lastSeq: null, lost: 0, bad: 0, lines: 0, lastT: null, gaps: 0, gapMs: 0,
        tare: null, needTare: true, cz: new K.Integrator(), last: null, lr: null,
        htare: null, needHeadTare: true, head: null, // zero posture + head angles computed like the firmware
        // per-second counters of new values per sensor (from the flags "updated" bits)
        win: { L: 0, R: 0, C: 0, lines: 0 }, rate: { L: 0, R: 0, C: 0, lines: 0 }, seen: { L: 0, R: 0, C: 0 },
        skewWin: [], skew: null, // left/right read-time gap (ms) of the lines in the last second -> {mean, max}
        rec: { on: false, rows: [], t0: 0, lostAt0: 0, downloaded: true, startedIso: '', endedIso: '', boot: null, cal: null },
        label: 'free', step: null, ref: null, refs: [], stepLog: [],
        run: null, // {steps, i, start}
    };
    const series = { L: [], R: [], C: [], LR: [], SK: [] }; // {t, euler[3], acc[3], gyro[3]} / {t, v}

    /* ---------- log ---------- */
    const logEl = $('log');
    function log(text, tone) {
        const li = document.createElement('li');
        if (tone) li.dataset.tone = tone;
        li.innerHTML = '<time></time><span></span>';
        li.children[0].textContent = new Date().toLocaleTimeString('en-GB');
        li.children[1].textContent = text;
        logEl.appendChild(li);
        while (logEl.children.length > 80) logEl.firstChild.remove();
        logEl.scrollTop = logEl.scrollHeight;
    }

    /* ---------- device events ---------- */
    device.on('status', ({ state, message }) => {
        const chip = $('conn');
        chip.dataset.state = state;
        chip.classList.toggle('sim', device.simulated);
        chip.textContent = (device.simulated ? 'ข้อมูลจำลอง: ' : '') + (CHIP[state] || state);
        chip.title = message || '';
        if (state === 'error' || state === 'stale') log(message || state, 'bad');
    });
    device.on('line', (m) => {
        if (m.type === 'log') log(m.text, /RATE/.test(m.text) ? '' : /error|fail|stale|disconnect|NO_ACK/i.test(m.text) ? 'warn' : '');
        else if (m.type === 'raw' && m.text && !/^[\x00-\x1f�]+$/.test(m.text)) log(m.text.slice(0, 160), 'warn');
    });
    device.on('collectHeader', (m) => {
        const h = K.parseHeader(m.text);
        if (!h) return;
        const first = !st.header;
        st.header = h;
        if (!K.FORMATS.includes(h.format)) log(`เฟิร์มแวร์ส่งรูปแบบ ${h.format} แต่หน้านี้อ่านได้แค่รูปแบบ ${K.FORMATS.join(', ')} ต้องอัปเดตให้ตรงกัน`, 'bad');
        else if (first && h.format !== K.FORMAT) log(`เฟิร์มแวร์รุ่นเก่า (รูปแบบ ${h.format}) ยังอ่านได้ แต่ไม่มีอายุค่าของแต่ละเซ็นเซอร์ จึงดูเวลาห่างซ้าย-ขวาไม่ได้ flash รุ่นใหม่เพื่อใช้ส่วนนี้`, 'warn');
        else if (first) log(`เริ่มรับค่าดิบ ${h.rate_hz} Hz (I2C ${h.i2c_hz} Hz)`);
    });
    device.on('collect', (m) => onLine(m.text));

    function onLine(text) {
        const s = K.parseData(text);
        if (!s) { st.bad++; return; }
        const now = performance.now();
        st.lines++; st.win.lines++;
        st.lost += K.seqGap(st.lastSeq, s.seq);
        st.lastSeq = s.seq;
        // time gap on the board's clock: lines the board never made (loop stalled) do not show up as lost seq
        if (st.lastT !== null && s.tDev - st.lastT > 100 && s.tDev - st.lastT < 600000) { st.gaps++; st.gapMs += s.tDev - st.lastT - 20; }
        st.lastT = s.tDev;
        for (const k of ['L', 'R', 'C']) {
            if (s[k]) { st.seen[k] = now; if (s[k].updated) st.win[k]++; }
        }
        if (s.L && s.R && st.needTare) { st.tare = { L: s.L.q, R: s.R.q }; st.needTare = false; }
        st.lr = K.lrDeg(s.L && s.L.q, s.R && s.R.q, st.tare);
        if ((s.L || s.R) && (st.needHeadTare || (s.L && st.htare && !st.htare.L) || (s.R && st.htare && !st.htare.R))) {
            st.htare = K.headTare(s); st.needHeadTare = false;
        }
        st.head = K.firmwareHead(s, st.htare);
        const cz = s.C ? st.cz.add(s.tDev, s.C.gyro[2]) : null;
        st.last = s;

        const t = s.tDev;
        // if the board rebooted (t_dev_ms jumped backwards), clear stale points so the chart does not draw backward lines
        for (const k in series) { const a = series[k]; if (a.length && t < a[a.length - 1].t) a.length = 0; }
        for (const k of ['L', 'R']) if (s[k]) series[k].push({ t, euler: s[k].euler, acc: s[k].acc, gyro: s[k].gyro });
        if (s.C) series.C.push({ t, euler: [s.C.tilt[0], s.C.tilt[1], null], acc: s.C.acc, gyro: s.C.gyro });
        if (st.lr !== null) series.LR.push({ t, v: st.lr });
        if (s.skewMs !== null) { series.SK.push({ t, v: s.skewMs }); st.skewWin.push(s.skewMs); }
        for (const k in series) { const a = series[k]; while (a.length && a[0].t < t - WINDOW_MS) a.shift(); if (a.length && a[a.length - 1].t < t - WINDOW_MS) a.length = 0; }

        if (st.rec.on) {
            st.rec.rows.push(K.rowFromSample(s, { tHost: now - st.rec.t0, label: st.label, step: st.step, ref: st.ref, lr: st.lr, cz, simulated: device.simulated }));
        }
    }

    setInterval(() => {
        st.rate = Object.assign({}, st.win);
        st.win = { L: 0, R: 0, C: 0, lines: 0 };
        const sk = st.skewWin;
        st.skew = sk.length ? { mean: sk.reduce((a, b) => a + b, 0) / sk.length, max: Math.max(...sk) } : null;
        st.skewWin = [];
    }, 1000);

    /* ---------- toolbar ---------- */
    $('connect').addEventListener('click', async () => {
        if (demo) return startDemo();
        const ok = await device.connect();
        if (ok) log('เชื่อมต่อแล้ว กด "เริ่มส่งค่าดิบ" ให้บอร์ดส่งค่า 50 Hz');
    });
    /* ---------- Wi-Fi source (api/collect.php) ---------- */
    let wifiId = null;
    async function loadWifiDevices() {
        if (demo || device.source === 'wifi') return;
        let list;
        try {
            const r = await fetch('api/devices.php', { cache: 'no-store' });
            if (!r.ok) throw new Error();
            list = (await r.json()).devices || [];
        } catch (e) { $('wifiBox').hidden = true; return; } // no server or no database: USB only
        const sel = $('wifiDevice'), keep = sel.value;
        sel.replaceChildren(...list.map((d) => {
            const o = document.createElement('option');
            o.value = String(d.id);
            o.textContent = `${d.name || d.device_uid}${d.online ? '' : ' (ไม่ได้ส่งข้อมูล)'}`;
            return o;
        }));
        if (keep && list.some((d) => String(d.id) === keep)) sel.value = keep;
        else { const on = list.find((d) => d.online); if (on) sel.value = String(on.id); }
        $('wifiBox').hidden = list.length === 0;
    }
    $('connectWifi').addEventListener('click', async () => {
        const id = Number($('wifiDevice').value);
        if (!id) return;
        if (st.rec.on) stopRecording();
        stopRun();
        wifiId = id;
        const name = $('wifiDevice').selectedOptions[0] ? $('wifiDevice').selectedOptions[0].textContent : String(id);
        await device.startRemote(new K.RemoteSource(id, { onInfo: (text, tone) => log(text, tone) }));
        // Over Wi-Fi nothing arrives until the board is in collect mode, so ask for raw data right away
        // (over USB the 5 Hz JSON shows up first and the user presses "เริ่มส่งค่าดิบ" themselves).
        streamOn();
        log(`เชื่อมต่อ ${name} ผ่าน Wi-Fi แล้ว ขอค่าดิบจากหูฟังแล้ว รอราว 1–2 วินาที`);
    });
    setInterval(loadWifiDevices, 5000);

    $('disconnect').addEventListener('click', async () => {
        if (st.rec.on) stopRecording();
        stopRun();
        await device.disconnect();
    });
    $('streamOn').addEventListener('click', () => streamOn());
    $('streamOff').addEventListener('click', () => {
        if (!device.connected) return;
        device.send('n\n').then((ok) => { if (!ok && device.source === 'wifi') log('ส่งคำสั่งหยุดไปเซิร์ฟเวอร์ไม่ได้', 'warn'); });
    });
    $('zero').addEventListener('click', async () => {
        st.needTare = true; st.needHeadTare = true; st.cz.reset();
        if (!device.connected) return;
        const r = await device.zero();
        log(r.ok ? `ตั้งท่าเริ่มต้นแล้ว (calibration_id ${r.calibrationId})` : `ตั้งท่าเริ่มต้นไม่สำเร็จ (${r.code})`, r.ok ? '' : 'warn');
    });
    function streamOn() {
        if (!device.connected) { log('ยังไม่ได้เชื่อมต่อ', 'warn'); return false; }
        st.lastSeq = null; st.lastT = null; st.needTare = true; st.needHeadTare = true;
        device.send('r\n').then((ok) => { if (!ok && device.source === 'wifi') log('ส่งคำสั่งไปเซิร์ฟเวอร์ไม่ได้ ลองกดอีกครั้ง', 'warn'); });
        return true;
    }
    async function startDemo() {
        await device.startSimulation(new K.CollectSimulator());
        streamOn();
    }

    /* ---------- recording ---------- */
    $('record').addEventListener('click', () => (st.rec.on ? stopRecording() : startRecording()));
    function startRecording() {
        if (!device.connected) { log('เชื่อมต่อก่อนเริ่มบันทึก', 'warn'); return false; }
        if (st.rec.rows.length && !st.rec.downloaded && !confirm('ข้อมูลรอบก่อนยังไม่ได้ดาวน์โหลด เริ่มใหม่จะลบทิ้ง ต้องการเริ่มใหม่หรือไม่')) return false;
        if (Date.now() - device.lastCollectAt > 1000) streamOn(); // board still in v2 mode: start the raw stream
        Object.assign(st.rec, { on: true, rows: [], t0: performance.now(), lostAt0: st.lost, downloaded: false, startedIso: new Date().toISOString(), endedIso: '', boot: device.bootId, cal: device.calibrationId });
        st.refs = []; st.stepLog = []; st.cz.reset();
        setLabel(st.label, st.step);
        log('เริ่มบันทึก');
        renderRecButtons();
        return true;
    }
    function stopRecording() {
        if (!st.rec.on) return;
        st.rec.on = false; st.rec.endedIso = new Date().toISOString();
        closeStepLog();
        log(`หยุดบันทึก ${st.rec.rows.length} แถว`);
        renderRecButtons();
    }
    function renderRecButtons() {
        const b = $('record');
        b.setAttribute('aria-pressed', String(st.rec.on));
        b.textContent = st.rec.on ? 'หยุดบันทึก' : 'เริ่มบันทึก';
        const has = st.rec.rows.length > 0;
        $('dlCsv').disabled = !has; $('dlJson').disabled = !has;
        document.querySelector('.now-label').dataset.rec = st.rec.on ? 'on' : 'off';
    }

    /* ---------- labels, steps and reference angle ---------- */
    function setLabel(label, step) {
        if (st.rec.on && (label !== st.label || step !== st.step)) closeStepLog();
        st.label = label; st.step = step; st.ref = null;
        $('refNow').textContent = '';
        if (st.rec.on) st.stepLog.push({ step, label, start_ms: Math.round(performance.now() - st.rec.t0), end_ms: null });
        $('curLabel').textContent = label;
        $('curLabelTh').textContent = K.LABELS[label] || '';
        renderLabelButtons(); renderSteps();
    }
    function closeStepLog() {
        const last = st.stepLog[st.stepLog.length - 1];
        if (last && last.end_ms === null) last.end_ms = Math.round(performance.now() - st.rec.t0);
    }
    $('refApply').addEventListener('click', () => {
        const v = Number(String($('refAngle').value).replace(',', '.'));
        if (!$('refAngle').value.trim() || !Number.isFinite(v) || v < 0 || v > 90) { $('refNow').textContent = 'ใส่ตัวเลข 0–90'; return; }
        st.ref = v;
        $('refNow').textContent = `ใช้ ${v}° กับ ${st.label}`;
        if (st.rec.on) st.refs.push({ t_ms: Math.round(performance.now() - st.rec.t0), label: st.label, step: st.step, ref_angle_deg: v });
    });

    function protocolSteps() {
        const { steps, errors } = K.parseProtocol($('protocol').value);
        $('protocolErr').textContent = errors.length ? `อ่านบรรทัด ${errors.join(', ')} ไม่ได้ (ข้ามไป)` : '';
        const trans = Math.max(0, Math.min(30, Number($('transSec').value) || 0));
        return K.withTransitions(steps, trans);
    }
    function renderSteps() {
        const list = $('stepList');
        const steps = st.run ? st.run.steps : protocolSteps();
        list.textContent = '';
        steps.forEach((s, i) => {
            const li = document.createElement('li');
            if (s.auto) li.dataset.auto = '';
            if (st.run) li.dataset.state = i < st.run.i ? 'done' : i === st.run.i ? 'now' : '';
            li.innerHTML = '<span></span><span class="sec"></span>';
            li.children[0].textContent = s.auto ? K.LABELS.transition : `${s.label}  ${K.LABELS[s.label] ? '· ' + K.LABELS[s.label] : ''}`;
            li.children[1].textContent = `${s.seconds} วิ`;
            list.appendChild(li);
        });
        const now = list.querySelector('[data-state="now"]');
        if (now) now.scrollIntoView({ block: 'nearest' });
    }
    function manualLabels() {
        const seen = new Set();
        K.parseProtocol($('protocol').value).steps.forEach((s) => seen.add(s.label));
        seen.add('free'); seen.add('transition');
        return [...seen];
    }
    function renderLabelButtons() {
        const box = $('labelButtons');
        box.textContent = '';
        manualLabels().forEach((label, i) => {
            const b = document.createElement('button');
            b.type = 'button'; b.className = 'btn btn-sm';
            b.setAttribute('aria-pressed', String(st.label === label && st.step === null));
            b.title = K.LABELS[label] || label;
            b.innerHTML = i < 9 ? '<kbd></kbd><span></span>' : '<span></span>';
            if (i < 9) b.firstChild.textContent = String(i + 1);
            b.lastChild.textContent = label;
            b.addEventListener('click', () => { stopRun(); setLabel(label, null); });
            box.appendChild(b);
        });
    }
    document.addEventListener('keydown', (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
        const n = Number(e.key);
        if (n >= 1 && n <= 9) {
            const label = manualLabels()[n - 1];
            if (label) { stopRun(); setLabel(label, null); e.preventDefault(); }
        }
    });

    /* ---------- guided protocol ---------- */
    let audio = null;
    function beep(freq, ms) {
        if (!$('beep').checked) return;
        try {
            audio = audio || new (window.AudioContext || window.webkitAudioContext)();
            const o = audio.createOscillator(), g = audio.createGain();
            o.frequency.value = freq; g.gain.value = 0.08;
            o.connect(g); g.connect(audio.destination);
            o.start(); o.stop(audio.currentTime + ms / 1000);
        } catch (e) { /* no audio */ }
    }
    $('runStart').addEventListener('click', () => {
        const steps = protocolSteps();
        if (!steps.length) { $('protocolErr').textContent = 'ยังไม่มีท่าในรายการ'; return; }
        if (!st.rec.on && !startRecording()) return;
        st.run = { steps, i: -1, start: 0, lastTick: -1 };
        nextStep();
    });
    $('runSkip').addEventListener('click', () => { if (st.run) nextStep(); });
    $('runStop').addEventListener('click', () => { stopRun(); setLabel('free', null); });
    function nextStep() {
        const r = st.run;
        r.i++;
        if (r.i >= r.steps.length) { stopRun(); setLabel('free', null); beep(660, 150); setTimeout(() => beep(880, 300), 200); log('ครบทุกท่าแล้ว'); return; }
        r.start = performance.now(); r.lastTick = -1;
        const s = r.steps[r.i];
        setLabel(s.label, r.i);
        if (!s.auto) beep(880, 250);
        renderRun();
    }
    function stopRun() {
        if (!st.run) return;
        st.run = null;
        renderRun(); renderSteps();
    }
    function renderRun() {
        const on = !!st.run;
        $('runSkip').disabled = !on; $('runStop').disabled = !on; $('runStart').disabled = on;
        $('countdown').hidden = !on;
        if (!on) $('nextLabel').textContent = '';
    }
    setInterval(() => {
        const r = st.run;
        if (!r) return;
        const s = r.steps[r.i];
        const left = s.seconds - (performance.now() - r.start) / 1000;
        if (left <= 0) { nextStep(); return; }
        const sec = Math.ceil(left);
        $('countdown').textContent = `${sec} วิ`;
        const next = r.steps[r.i + 1];
        $('nextLabel').textContent = next ? `ถัดไป: ${next.auto ? K.LABELS.transition : (K.LABELS[next.label] || next.label)}` : 'ท่าสุดท้าย';
        // count-in during the transition before a posture
        if (s.auto && sec <= 3 && sec !== r.lastTick) { r.lastTick = sec; beep(520, 80); }
    }, 100);

    /* ---------- protocol editor ---------- */
    $('protocol').value = load('protocol', K.DEFAULT_PROTOCOL);
    $('transSec').value = load('transSec', '3');
    const onProtoChange = () => { save('protocol', $('protocol').value); save('transSec', $('transSec').value); if (!st.run) { renderSteps(); renderLabelButtons(); } };
    $('protocol').addEventListener('input', onProtoChange);
    $('transSec').addEventListener('input', onProtoChange);
    $('protoReset').addEventListener('click', () => { $('protocol').value = K.DEFAULT_PROTOCOL; onProtoChange(); });
    $('protoShuffle').addEventListener('click', () => {
        const { steps } = K.parseProtocol($('protocol').value);
        $('protocol').value = K.shuffleMiddle(steps).map((s) => `${s.label},${s.seconds}`).join('\n');
        onProtoChange();
    });

    /* ---------- session metadata ---------- */
    ['mSubject', 'mSession', 'mPlacement', 'mNotes'].forEach((id) => {
        $(id).value = load(id, $(id).value);
        $(id).addEventListener('input', () => save(id, $(id).value));
    });

    /* ---------- download ---------- */
    function baseName() {
        const subject = ($('mSubject').value.trim() || 'P00').replace(/[^A-Za-z0-9_-]/g, '');
        const session = ($('mSession').value.trim() || '1').replace(/[^A-Za-z0-9_-]/g, '');
        const d = st.rec.startedIso ? new Date(st.rec.startedIso) : new Date();
        const p = (n) => String(n).padStart(2, '0');
        const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
        return `${device.simulated ? 'SIM_' : ''}${subject || 'P00'}_s${session || '1'}_${stamp}`;
    }
    function download(name, parts, type) {
        const url = URL.createObjectURL(new Blob(parts, { type }));
        const a = document.createElement('a');
        a.href = url; a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
    }
    function metadata() {
        const rows = st.rec.rows;
        return {
            note: 'ข้อมูลเพื่อพัฒนาแบบจำลอง ไม่ใช่การวินิจฉัยทางการแพทย์',
            simulated: device.simulated,
            source: device.source, // usb | wifi | sim (Wi-Fi: t_host_ms follows when lines reached the page, use t_ms)
            wifi_device_id: device.source === 'wifi' ? wifiId : null,
            collect_format: K.FORMAT,
            started: st.rec.startedIso, ended: st.rec.endedIso || null,
            subject: $('mSubject').value.trim(), session: $('mSession').value.trim(),
            placement: $('mPlacement').value.trim(), notes: $('mNotes').value.trim(),
            firmware_header: st.header,
            boot_id: st.rec.boot, calibration_id_at_start: st.rec.cal, calibration_id_now: device.calibrationId,
            rows: rows.length,
            duration_s: rows.length ? Math.round(rows[rows.length - 1][0]) / 1000 : 0,
            lost_lines: st.lost - st.rec.lostAt0,
            protocol: protocolSteps(), steps: st.stepLog, reference_angles: st.refs,
            columns: K.COLUMNS,
            units: {
                t_host_ms: 'ms since recording start (browser clock)', t_dev_ms: 'ms (ESP32 millis)',
                q: 'unit quaternion w,x,y,z (BNO085 report 0x28)', acc: 'm/s² (BNO085 0x01 / MPU6050 ±2 g)', gyro: '°/s (BNO085 0x02 / MPU6050 ±250 °/s)',
                ex_ey_ez: '° Euler in the chip axes (quaternionToEulerDeg), not head pitch/roll/yaw',
                C_ex_C_ey: '° tilt from MPU accel: atan2(ay,az), atan2(ax,az)', C_ez_gyro: '° integrated MPU z gyro since recording start (drifts)',
                lr_deg: '° rotation difference between ears since tare', acc_status: 'BNO085 rotation vector accuracy 0-3',
                flags: 'bit0-2 L/R/C7 fresh, bit3-5 L/R/C7 new value since previous line',
            },
        };
    }
    $('dlCsv').addEventListener('click', () => {
        download(`${baseName()}.csv`, K.csvChunks(st.rec.rows), 'text/csv;charset=utf-8');
        if (!st.rec.on) st.rec.downloaded = true;
    });
    $('dlJson').addEventListener('click', () => download(`${baseName()}.json`, [JSON.stringify(metadata(), null, 2)], 'application/json'));
    window.addEventListener('beforeunload', (e) => {
        if (st.rec.rows.length && (!st.rec.downloaded || st.rec.on)) { e.preventDefault(); e.returnValue = ''; }
    });

    /* ---------- 3D axes of each sensor (replaces the head model) ---------- */
    const view = { layout: load('layout', 'split'), align: load('align', 'raw') };
    document.querySelectorAll('input[name="layout"]').forEach((r) => {
        r.checked = r.value === view.layout;
        r.addEventListener('change', () => { if (r.checked) { view.layout = r.value; save('layout', r.value); if (axes) axes.setLayout(r.value); } });
    });
    document.querySelectorAll('input[name="align"]').forEach((r) => {
        r.checked = r.value === view.align;
        r.addEventListener('change', () => { if (r.checked) { view.align = r.value; save('align', r.value); } });
    });
    let axes = null;
    if (location.protocol !== 'file:') {
        import(new URL('assets/axes-view.js', document.baseURI).href)
            .then((m) => { axes = m.createAxesView($('cAxes')); axes.setLayout(view.layout); })
            .catch((e) => { console.error(e); $('rSource').textContent = 'แสดงภาพ 3 มิติไม่ได้'; });
    } else {
        $('rSource').textContent = 'เปิดผ่าน http เพื่อดูภาพ 3 มิติ';
    }
    $('viewReset').addEventListener('click', () => { if (axes) axes.resetView(); });
    if (window.matchMedia) window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (axes) axes.refreshTheme(); });

    const isFresh = (k, now) => !!st.last && !!st.last[k] && now - st.seen[k] < 1500;
    /** What the 3D view and the readout show for each sensor: orientation (raw or aligned) and world accel. */
    function poses(now) {
        const s = st.last, out = {};
        const tare = st.tare;
        const canAlign = !!(tare && tare.L && tare.R);
        for (const k of ['L', 'R']) {
            const e = s && s[k];
            if (!e) { out[k] = null; continue; }
            let q = K.qNorm(e.q);
            if (k === 'R' && view.align === 'aligned' && canAlign) q = K.alignTo(e.q, tare.R, tare.L);
            out[k] = { q, qRaw: K.qNorm(e.q), acc: e.acc, gyro: e.gyro, accWorld: K.worldAcc(e.q, e.acc).world, live: isFresh(k, now) };
        }
        const c = s && s.C;
        out.C = c ? { q: K.gravityQuat(c.acc), acc: c.acc, gyro: c.gyro, accWorld: null, live: isFresh('C', now) } : null;
        out.canAlign = canAlign;
        return out;
    }
    function frame() {
        if (axes) {
            const p = poses(performance.now());
            const overlay = view.layout === 'overlay';
            for (const k of ['L', 'R', 'C']) {
                const v = p[k];
                axes.setSensor(k, {
                    q: v ? v.q : null,
                    accWorld: v ? (v.accWorld || (v.q ? K.qRotate(v.q, v.acc) : null)) : null,
                    live: !!v && v.live,
                    visible: !(overlay && k === 'C'),
                    ghost: overlay && k === 'R',
                });
            }
        }
        requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);

    /* readout table under the 3D view, built once */
    const ROWS = [
        { g: 'การหมุน' },
        { k: 'q', t: 'quaternion w x y z' },
        { k: 'e', t: 'มุมรอบแกนชิป x y z (°)' },
        { k: 'ax0', t: 'แกน x ชี้ไป', c: 'ax-x' },
        { k: 'ax1', t: 'แกน y ชี้ไป', c: 'ax-y' },
        { k: 'ax2', t: 'แกน z ชี้ไป', c: 'ax-z' },
        { k: 'up', t: 'z โลกตรงแรงโน้มถ่วง' },
        { g: 'การเคลื่อนที่' },
        { k: 'a', t: 'accel x y z (m/s²)' },
        { k: 'an', t: 'ขนาด accel (m/s²)' },
        { k: 'lin', t: 'ความเร่งเมื่อตัดแรงโน้มถ่วง (m/s²)' },
        { k: 'g', t: 'gyro x y z (°/s)' },
        { k: 'gn', t: 'ความเร็วหมุนรวม (°/s)' },
        { g: 'สัญญาณ' },
        { k: 'acc', t: 'ความแม่นยำ (0–3)' },
        { k: 'age', t: 'อายุค่า (ms)' },
    ];
    const cells = {};
    (function buildReadout() {
        const body = $('readout');
        for (const r of ROWS) {
            const tr = document.createElement('tr');
            const th = document.createElement('th');
            th.scope = 'row'; th.textContent = r.g || r.t;
            tr.appendChild(th);
            if (r.g) { tr.className = 'grp'; th.colSpan = 4; body.appendChild(tr); continue; }
            if (r.c) th.className = r.c;
            for (const s of ['L', 'R', 'C']) {
                const td = document.createElement('td');
                td.textContent = '–';
                tr.appendChild(td);
                cells[`${s}.${r.k}`] = td;
            }
            body.appendChild(tr);
        }
    })();
    const elev = (v) => { const d = Math.asin(Math.max(-1, Math.min(1, v[2]))) * 180 / Math.PI; return `${d >= 0 ? '↑' : '↓'}${Math.abs(d).toFixed(0)}°`; };
    function setCell(id, text, tone) { const td = cells[id]; if (td.textContent !== text) td.textContent = text; if (tone !== undefined) td.dataset.tone = tone; }

    function renderRotation(now) {
        const p = poses(now);
        const s = st.last;
        const anyLive = ['L', 'R', 'C'].some((k) => p[k] && p[k].live);
        const chip = $('rSource');
        if (axes || location.protocol === 'file:') {
            if (axes) {
                chip.classList.toggle('sim', device.simulated);
                chip.dataset.state = anyLive ? 'live' : 'idle';
                chip.textContent = !anyLive ? 'ยังไม่มีค่า' : device.simulated ? 'ข้อมูลจำลอง' : 'จากเซ็นเซอร์';
            }
        }
        $('rotHint').textContent = view.align === 'aligned'
            ? (p.canAlign ? 'จัดแนวแล้ว: หูขวาถูกหมุนให้เหมือนติดแนวเดียวกับหูซ้าย ณ ท่าตอนตั้งท่าเริ่มต้น ถ้าศีรษะหมุนทั้งชิ้น แกนสองหูจะชี้ทางเดียวกันตลอด ส่วนที่ต่างคือ δ'
                : 'ยังจัดแนวไม่ได้ ต้องมีค่าจากทั้งสองหู แล้วกด "ตั้งท่าเริ่มต้น" ตอนนี้จึงแสดงตามที่ติดจริง')
            : 'แสดงตามที่ชิปติดจริง สองหูติดกลับด้านกันจึงชี้คนละทาง ↑/↓ ในตาราง = แกนนั้นชี้เหนือหรือใต้แนวราบกี่องศา';

        for (const k of ['L', 'R']) {
            const v = p[k], e = s && s[k];
            if (!v || !e) { ROWS.forEach((r) => r.k && setCell(`${k}.${r.k}`, '–', '')); continue; }
            setCell(`${k}.q`, vec(v.qRaw, 3));
            setCell(`${k}.e`, vec(e.euler, 1));
            K.worldAxes(v.q).forEach((a, i) => setCell(`${k}.ax${i}`, `${K.dirName(a)} ${elev(a)}`));
            const up = K.worldUpCheck(e.q, e.acc);
            setCell(`${k}.up`, up === null ? 'กำลังขยับ' : up.toFixed(2), up === null ? '' : up > 0.97 ? 'ok' : 'warn');
            setCell(`${k}.a`, vec(e.acc, 2));
            setCell(`${k}.an`, f(Math.hypot(...e.acc), 2));
            setCell(`${k}.lin`, f(Math.hypot(...K.worldAcc(e.q, e.acc).linear), 2));
            setCell(`${k}.g`, vec(e.gyro, 1));
            setCell(`${k}.gn`, f(Math.hypot(...e.gyro), 1));
            setCell(`${k}.acc`, String(e.accuracy), e.accuracy >= 2 ? 'ok' : 'warn');
            setCell(`${k}.age`, e.ageMs === null || e.ageMs === undefined ? 'ไม่มี (format 1)' : String(e.ageMs));
        }
        const c = s && s.C;
        if (!c) ROWS.forEach((r) => r.k && setCell(`C.${r.k}`, '–', ''));
        else {
            const qg = K.gravityQuat(c.acc);
            setCell('C.q', 'ไม่มี (MPU)');
            setCell('C.e', `${f(c.tilt[0], 1)}  ${f(c.tilt[1], 1)}  –`);
            K.worldAxes(qg).forEach((a, i) => setCell(`C.ax${i}`, `ไม่รู้ทิศหัน ${elev(a)}`));
            setCell('C.up', 'ใช้ accel แทน');
            setCell('C.a', vec(c.acc, 2));
            setCell('C.an', f(Math.hypot(...c.acc), 2));
            setCell('C.lin', `${f(Math.abs(Math.hypot(...c.acc) - 9.80665), 2)} (ขนาดอย่างเดียว)`);
            setCell('C.g', vec(c.gyro, 1));
            setCell('C.gn', f(Math.hypot(...c.gyro), 1));
            setCell('C.acc', 'ไม่มี');
            setCell('C.age', c.ageMs === null || c.ageMs === undefined ? 'ไม่มี (format 1)' : String(c.ageMs));
        }

        // left vs right
        const L = s && s.L, R = s && s.R;
        const raw = L && R ? K.relRotation(L.q, R.q) : null;
        $('cRaw').textContent = raw ? `${raw.angle.toFixed(1)}°` : '–';
        $('cRawE').textContent = raw ? vec(raw.euler, 1) : '–';
        const al = L && R && p.canAlign ? K.relRotation(L.q, K.alignTo(R.q, st.tare.R, st.tare.L)) : null;
        $('cAl').textContent = st.lr === null ? '–' : `${st.lr.toFixed(1)}°`;
        $('cAlE').textContent = al ? vec(al.euler, 1) : '–';
        const h = st.head;
        $('cFw').textContent = h ? `${f(h.raw.pitch, 1)} / ${f(h.raw.roll, 1)} / ${f(h.raw.yaw, 1)}` : '–';
    }

    /* ---------- charts ---------- */
    let colors = null;
    function readColors() {
        const cs = getComputedStyle(document.documentElement);
        const v = (n) => cs.getPropertyValue(n).trim();
        colors = { x: v('--sx'), y: v('--sy'), z: v('--sz'), line: v('--line'), ink2: v('--ink-2'), warn: v('--warn') };
    }
    readColors();
    if (window.matchMedia) window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', readColors);

    function drawChart(canvas, pts, pick, n) {
        const dpr = window.devicePixelRatio || 1;
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!w || !h) return;
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
        const g = canvas.getContext('2d');
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, w, h);
        if (!pts.length) return;
        let lo = Infinity, hi = -Infinity;
        for (const p of pts) for (let i = 0; i < n; i++) { const v = pick(p, i); if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
        if (!Number.isFinite(lo)) return;
        if (hi - lo < 1e-6) { lo -= 1; hi += 1; }
        const pad = (hi - lo) * 0.1; lo -= pad; hi += pad;
        const tEnd = pts[pts.length - 1].t, tStart = tEnd - WINDOW_MS;
        const X = (t) => ((t - tStart) / WINDOW_MS) * w, Y = (v) => h - 4 - ((v - lo) / (hi - lo)) * (h - 8);
        if (lo < 0 && hi > 0) { g.strokeStyle = colors.line; g.lineWidth = 1; g.beginPath(); g.moveTo(0, Y(0)); g.lineTo(w, Y(0)); g.stroke(); }
        const cols = n === 1 ? [colors.warn] : [colors.x, colors.y, colors.z];
        for (let i = 0; i < n; i++) {
            g.strokeStyle = cols[i]; g.lineWidth = 1.5; g.beginPath();
            let pen = false, prevT = null;
            for (const p of pts) {
                const v = pick(p, i);
                if (!Number.isFinite(v) || (prevT !== null && (p.t - prevT > 200 || p.t < prevT))) { pen = false; prevT = p.t; if (!Number.isFinite(v)) continue; }
                if (pen) g.lineTo(X(p.t), Y(v)); else { g.moveTo(X(p.t), Y(v)); pen = true; }
                prevT = p.t;
            }
            g.stroke();
        }
        g.fillStyle = colors.ink2; g.font = '10px ' + getComputedStyle(document.body).getPropertyValue('--mono');
        g.fillText((hi - pad).toFixed(1), 4, 11); g.fillText((lo + pad).toFixed(1), 4, h - 4);
    }
    const canvases = [...document.querySelectorAll('.chart-group canvas')].map((c) => ({ c, s: c.dataset.s || c.closest('.chart-group').dataset.s, k: c.dataset.k }));
    function drawAll() {
        for (const { c, s, k } of canvases) {
            if (k === 'lr' || k === 'skew') drawChart(c, series[s], (p) => p.v, 1);
            else drawChart(c, series[s], (p, i) => p[k][i], 3);
        }
    }

    /* ---------- render loop ---------- */
    const f = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '–');
    const vec = (a, d) => (a ? a.map((v) => f(v, d)).join('  ') : '–');
    function render() {
        const now = performance.now();
        const s = st.last;
        const age = (k) => (st.seen[k] ? now - st.seen[k] : Infinity);
        const card = (id, k, extra) => {
            const el = $(id), a = age(k);
            const state = !device.connected || a > 1500 ? 'absent' : st.rate[k] < 5 ? 'stale' : 'fresh';
            el.dataset.s = state;
            el.querySelector('em').textContent = state === 'fresh' ? 'ส่งค่าอยู่' : state === 'stale' ? 'ค่าไม่ขยับ' : 'ไม่มีค่า';
            $(id + 'info').textContent = state === 'absent' ? '–' : `${st.rate[k]} Hz${extra ? ' · ' + extra : ''}`;
        };
        card('sL', 'L', s && s.L ? `ความแม่นยำ ${s.L.accuracy}` : '');
        card('sR', 'R', s && s.R ? `ความแม่นยำ ${s.R.accuracy}` : '');
        card('sC', 'C', '');
        $('kRate').textContent = `${st.rate.lines} / ${K.RATE_HZ}`;
        $('kLost').textContent = st.lines ? `${st.lost} (${(100 * st.lost / (st.lines + st.lost)).toFixed(2)}%)` : '–';
        $('kBad').textContent = String(st.bad);
        $('kGap').textContent = st.lines ? (st.gaps ? `${st.gaps} ครั้ง รวม ${(st.gapMs / 1000).toFixed(1)} วินาที` : '0') : '–';
        const remote = device.remote;
        $('kDelayRow').style.display = remote && remote.delayMs !== null ? '' : 'none';
        if (remote && remote.delayMs !== null) $('kDelay').textContent = `${(remote.delayMs / 1000).toFixed(1)} วินาที`;
        $('kLr').textContent = st.lr === null ? '–' : `${st.lr.toFixed(1)}°`;
        $('kHeader').textContent = st.header ? `${st.header.format} / ${st.header.i2c_hz} Hz` : '–';
        $('kBoot').textContent = `${device.bootId ?? '–'} / ${device.calibrationId ?? '–'}`;

        // quality hint before recording
        const q = $('quality');
        const lostPct = st.lines ? 100 * st.lost / (st.lines + st.lost) : 0;
        let msg = '', tone = '';
        if (!device.connected) { msg = 'ยังไม่ได้เชื่อมต่อ'; tone = ''; }
        else if (!st.header && !st.lines) { msg = 'ยังไม่ได้รับค่าดิบ กด "เริ่มส่งค่าดิบ"'; tone = 'warn'; }
        else if (st.rate.lines < K.RATE_HZ * 0.9) { msg = `ได้แค่ ${st.rate.lines} บรรทัดต่อวินาที (ควรได้ ${K.RATE_HZ})`; tone = 'warn'; }
        else if (s && ((s.L && s.L.accuracy < 2) || (s.R && s.R.accuracy < 2))) { msg = 'ความแม่นยำของ BNO ต่ำกว่า 2 หมุนศีรษะเป็นเลข 8 สักครู่'; tone = 'warn'; }
        else if (st.lr !== null && st.lr > 10) { msg = `สองหูหมุนต่างกัน ${st.lr.toFixed(1)}° หูฟังอาจหลวม ตรวจแล้วกดตั้งท่าเริ่มต้นใหม่`; tone = 'bad'; }
        else if (st.skew && st.skew.mean > 10) { msg = `ค่าของสองหูอ่านห่างกันเฉลี่ย ${st.skew.mean.toFixed(0)} ms (ควรไม่เกิน 10) บัส I2C อาจอ่านไม่ทัน`; tone = 'warn'; }
        else if (lostPct > 1) { msg = `บรรทัดหาย ${lostPct.toFixed(1)}% ${device.source === 'wifi' ? 'สัญญาณ Wi-Fi อาจอ่อน หรือหูฟังส่งไม่ทัน' : 'ตรวจสาย USB'}`; tone = 'warn'; }
        else { msg = 'สัญญาณพร้อมบันทึก'; tone = 'ok'; }
        q.textContent = msg; q.dataset.tone = tone;

        // left/right sync
        const oldFmt = st.header && st.header.format !== K.FORMAT;
        $('kSkew').textContent = st.skew ? `${st.skew.mean.toFixed(1)} / ${st.skew.max} ms` : oldFmt ? 'เฟิร์มแวร์รุ่นเก่า' : '–';
        const ageOf = (k) => (s && s[k] && Number.isFinite(s[k].ageMs) ? s[k].ageMs : '–');
        $('kAge').textContent = s ? `${ageOf('L')} / ${ageOf('R')} / ${ageOf('C')} ms` : '–';

        // recording panel
        const rows = st.rec.rows.length;
        $('rStatus').textContent = st.rec.on ? 'กำลังบันทึก' : rows ? (st.rec.downloaded ? 'หยุดแล้ว ดาวน์โหลดแล้ว' : 'หยุดแล้ว ยังไม่ได้ดาวน์โหลด') : 'ยังไม่ได้บันทึก';
        $('rRows').textContent = rows.toLocaleString('en-US');
        const secs = rows ? Math.floor(st.rec.rows[rows - 1][0] / 1000) : 0;
        $('rTime').textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
        $('rLost').textContent = String(st.rec.on || rows ? st.lost - st.rec.lostAt0 : 0);
        $('rSize').textContent = rows ? `${(rows * 300 / 1048576).toFixed(1)} MB` : '–';

        $('linkHead').textContent = device.source === 'wifi' ? 'ผ่าน Wi-Fi' : 'สาย USB';

        drawAll();
        renderRotation(now);
    }
    setInterval(render, 100);

    /* ---------- start ---------- */
    renderSteps(); renderLabelButtons(); renderRecButtons(); renderRun();
    if (demo) {
        $('simBanner').hidden = false;
        $('connect').textContent = 'เริ่มข้อมูลจำลอง';
        startDemo();
    } else if (!device.supported) {
        loadWifiDevices();
        log('เบราว์เซอร์นี้เชื่อมต่อ USB ไม่ได้ ใช้ Chrome หรือ Edge บนคอมพิวเตอร์ รับผ่าน Wi-Fi แทน หรือเปิด ?demo เพื่อดูข้อมูลจำลอง', 'warn');
    } else {
        loadWifiDevices();
        device.connect({ auto: true }).then((ok) => { if (ok) log('เชื่อมต่อพอร์ตเดิมแล้ว กด "เริ่มส่งค่าดิบ"'); });
    }
})();
