-- ============================================================================
-- C7 WiFi path: 1 device -> many readings + raw lines for collect.html (MySQL / MariaDB)
-- ใช้กับ api/ingest.php และ api/devices.php อธิบายใน docs/WIFI.md
-- ingest.php สร้างตารางให้เองตอนรับข้อมูลครั้งแรก ไฟล์นี้ไว้สร้างเองผ่าน phpMyAdmin ถ้าต้องการ
-- (คนละชุดกับ db_init.sql ซึ่งเป็นตาราง posture_logs ของหน้า dev)
-- ============================================================================

CREATE TABLE IF NOT EXISTS c7_devices (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    device_uid VARCHAR(32) NOT NULL COMMENT 'รหัสประจำบอร์ด เช่น c7-a1b2c3d4e5f6 (มาจาก MAC ของ ESP32)',
    name VARCHAR(64) NULL COMMENT 'ชื่อที่ตั้งในหน้าตั้งค่าของบอร์ด',
    firmware VARCHAR(32) NULL COMMENT 'รุ่นเฟิร์มแวร์ที่บอร์ดรายงาน',
    last_boot_id INT UNSIGNED NULL COMMENT 'boot_id ของชุดข้อมูลล่าสุด',
    last_valid TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '1 = ตัวอย่างล่าสุดมีค่ามุมที่ใช้ได้',
    last_sensors TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'bit0 หูซ้าย, bit1 หูขวา, bit2 MPU ที่ต้นคอ',
    last_ip VARCHAR(45) NULL,
    created_at DATETIME NOT NULL COMMENT 'เวลาที่เห็นบอร์ดนี้ครั้งแรก',
    last_seen_at DATETIME NULL COMMENT 'เวลาที่บอร์ดส่งข้อมูลล่าสุด',
    UNIQUE KEY uq_c7_devices_uid (device_uid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS c7_readings (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    device_id INT UNSIGNED NOT NULL COMMENT 'c7_devices.id',
    boot_id INT UNSIGNED NOT NULL COMMENT 'เลขสุ่มของการเปิดเครื่องครั้งนั้น',
    seq INT UNSIGNED NOT NULL COMMENT 'ลำดับตัวอย่างนับจากเปิดเครื่อง',
    recorded_at DATETIME(3) NOT NULL COMMENT 'เวลาที่วัด = เวลาที่เซิร์ฟเวอร์รับ ลบอายุของตัวอย่าง',
    calibration_id INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'นับการตั้งศูนย์ ค่าที่ calibration_id ต่างกันเทียบกันตรง ๆ ไม่ได้',
    head_pitch FLOAT NOT NULL COMMENT 'ก้ม (+) / เงย (-) องศา',
    head_roll FLOAT NOT NULL COMMENT 'หูขวาลง (+) องศา',
    head_yaw FLOAT NOT NULL COMMENT 'หันซ้าย (+) องศา',
    mpu_tilt FLOAT NULL COMMENT 'มุม MPU ที่ต้นคอเทียบกับตอนตั้งศูนย์ NULL = ไม่มี MPU (CVA เป็นค่าประมาณ)',
    cva_angle FLOAT NOT NULL COMMENT 'มุม CVA ตามสูตร geometry 1 เซิร์ฟเวอร์คิดซ้ำทุกแถว',
    sensors TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'bit0 หูซ้าย, bit1 หูขวา, bit2 MPU ที่ต้นคอ',
    protocol_version TINYINT UNSIGNED NOT NULL DEFAULT 2,
    geometry_id TINYINT UNSIGNED NOT NULL DEFAULT 1,
    UNIQUE KEY uq_c7_readings_sample (device_id, boot_id, seq),
    KEY ix_c7_readings_time (device_id, recorded_at),
    CONSTRAINT fk_c7_readings_device FOREIGN KEY (device_id) REFERENCES c7_devices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- เก็บข้อมูลผ่าน Wi-Fi (collect.html): บรรทัดที่บอร์ดส่งต่อจาก USB ในโหมดเก็บข้อมูล เก็บไว้ 24 ชั่วโมง
CREATE TABLE IF NOT EXISTS c7_raw_lines (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    device_id INT UNSIGNED NOT NULL COMMENT 'c7_devices.id',
    boot_id INT UNSIGNED NOT NULL COMMENT 'เลขสุ่มของการเปิดเครื่องครั้งนั้น',
    rseq INT UNSIGNED NOT NULL COMMENT 'ลำดับบรรทัดที่ส่งผ่าน Wi-Fi นับจากเปิดเครื่อง',
    received_ms BIGINT UNSIGNED NOT NULL COMMENT 'เวลาที่เซิร์ฟเวอร์รับ (unix ms)',
    content TEXT NOT NULL COMMENT 'บรรทัด H / D / JSON / [ESP-LOG] แบบเดียวกับทาง USB',
    UNIQUE KEY uq_c7_raw_lines_line (device_id, boot_id, rseq),
    KEY ix_c7_raw_lines_time (received_ms),
    CONSTRAINT fk_c7_raw_lines_device FOREIGN KEY (device_id) REFERENCES c7_devices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS c7_collect_ctl (
    device_id INT UNSIGNED NOT NULL PRIMARY KEY COMMENT 'c7_devices.id',
    want TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '1 = หน้าเก็บข้อมูลขอค่าดิบ',
    page_seen INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'unix time ที่หน้าเก็บข้อมูลอ่านล่าสุด (หยุดอ่าน 30 วินาที = บอกบอร์ดให้หยุด)',
    cmd VARCHAR(8) NULL COMMENT 'คำสั่งรอส่งให้บอร์ดครั้งเดียว เช่น z = ตั้งศูนย์',
    CONSTRAINT fk_c7_collect_ctl_device FOREIGN KEY (device_id) REFERENCES c7_devices (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
