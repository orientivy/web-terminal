-- 1. 清理旧表（如果存在）
DROP TABLE IF EXISTS transactions;
DROP TABLE IF EXISTS customers;

-- 2. 创建客户表
CREATE TABLE customers (
    customer_id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_name TEXT NOT NULL,
    region TEXT NOT NULL,
    vip_level TEXT NOT NULL,
    register_date TEXT NOT NULL
);

-- 3. 创建交易流水表
CREATE TABLE transactions (
    tx_id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    category TEXT NOT NULL,
    amount REAL NOT NULL,
    pay_method TEXT NOT NULL,
    tx_status TEXT NOT NULL,
    tx_time TEXT NOT NULL
);

-- 4. 插入 10 条客户基础数据
INSERT INTO customers (customer_name, region, vip_level, register_date) VALUES
('张伟', '华东', '钻石会员', '2025-03-12'),
('李娜', '华北', '黄金会员', '2025-05-18'),
('王强', '华南', '普通会员', '2025-07-02'),
('刘洋', '西南', '铂金会员', '2025-08-25'),
('陈静', '华东', '钻石会员', '2025-09-14'),
('杨军', '华中', '普通会员', '2025-11-03'),
('赵敏', '华北', '黄金会员', '2026-01-19'),
('黄磊', '华南', '铂金会员', '2026-02-28'),
('周杰', '西北', '普通会员', '2026-04-10'),
('吴芳', '华东', '黄金会员', '2026-06-22');

-- 5. 使用递归 CTE 批量生成 100 条交易流水测试数据
WITH RECURSIVE seq(n) AS (
    SELECT 1
    UNION ALL
    SELECT n + 1 FROM seq WHERE n < 100
)
INSERT INTO transactions (customer_id, category, amount, pay_method, tx_status, tx_time)
SELECT 
    (n % 10) + 1 AS customer_id,
    CASE (n % 4)
        WHEN 0 THEN '云计算资源'
        WHEN 1 THEN '数据存储服务'
        WHEN 2 THEN 'API调用套餐'
        ELSE '安全防护包'
    END AS category,
    ROUND(50.0 + (n * 37.5) % 1500, 2) AS amount,
    CASE (n % 3)
        WHEN 0 THEN '企业网银'
        WHEN 1 THEN '支付宝'
        ELSE '微信支付'
    END AS pay_method,
    CASE (n % 5)
        WHEN 0 THEN 'refunded'
        WHEN 1 THEN 'pending'
        ELSE 'success'
    END AS tx_status,
    printf('2026-12-%02d %02d:%02d:00', (n % 23) + 1, (n * 3) % 24, (n * 7) % 60) AS tx_time
FROM seq;
