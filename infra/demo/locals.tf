locals {
  env         = "demo" # This stack has a single environment.
  name_prefix = "${var.project_name}-${local.env}"
  dist_dir    = "${path.module}/../../demo-harness/dist"

  # Drill-side rule: latency faults stay at or below this so checkout still answers inside the 5 s timeout.
  # The checkout code (demo-harness/src/lib/fault-flag.ts) does not clamp it.
  fault_latency_ms_max = 3000

  common_env = {
    DATABASE_URL = var.database_url
  }

  functions = {
    catalog = {
      reserved_concurrency = var.catalog_reserved_concurrency
      env                  = local.common_env
      layers               = []
    }
    checkout = {
      reserved_concurrency = var.checkout_reserved_concurrency
      # M8: FIS Lambda extension, only on checkout (never catalog or loadgen).
      layers = local.checkout_fis == null ? [] : [local.checkout_fis.layer_arn]
      env = merge(local.common_env, {
        FAULT_FLAG_PARAM = aws_ssm_parameter.checkout_fault_flag.name
        SUPABASE_DB_HOST = var.supabase_db_host
      }, try(local.checkout_fis.env, {})) # M8: FIS extension env (drill.tf), {} when the drill is off.
    }
  }
}
