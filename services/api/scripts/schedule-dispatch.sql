-- Run once as the database owner after migration 012 in a pg_cron environment.
CREATE EXTENSION IF NOT EXISTS pg_cron;
SELECT cron.schedule('yamu-scheduled-dispatch','* * * * *','SELECT yamu.dispatch_due()');
