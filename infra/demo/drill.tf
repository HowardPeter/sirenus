# --- M8 Nightmare Drill ----------------------------------------------------------
# The drill backend lives in ./drill (child module, same state). drill_enabled = false builds none of
# it and leaves checkout without the FIS extension, so this stack still applies without the core.
# Plan: docs/briefs/m8-drill-engine-infra.md. Design: .kiro/specs/drill-engine/design.md.
# Variables (drill_enabled, core_outputs_file, drill_*, fis_slow_poll_seconds) are in variables.tf.

locals {
  # Demo depends on core; the core never reads demo. Same pattern as the scripts (no remote state).
  core = var.drill_enabled ? jsondecode(file(var.core_outputs_file)) : null
}

module "drill" {
  source = "./drill"
  count  = var.drill_enabled ? 1 : 0

  name_prefix           = local.name_prefix
  project_name          = var.project_name
  env                   = local.env
  tags                  = var.tags
  log_retention_days    = var.log_retention_days
  workload_boundary_arn = var.workload_boundary_arn

  dist_dir      = abspath(local.dist_dir)
  build_dir     = abspath("${path.module}/.build")
  scenarios_dir = abspath("${path.module}/../../demo-harness/scenarios")
  asl_file      = abspath("${path.module}/../../demo-harness/drill/state-machine.asl.json")
  core          = local.core

  checkout_function_arn      = aws_lambda_function.fn["checkout"].arn
  page_alarms                = local.page_alarm_outputs
  loadgen_schedule_name      = aws_scheduler_schedule.loadgen.name
  loadgen_schedule_group     = aws_scheduler_schedule.loadgen.group_name
  loadgen_scheduler_role_arn = aws_iam_role.loadgen_scheduler.arn
  loadgen_function_arn       = aws_lambda_function.loadgen.arn
  fault_flag_param_name      = aws_ssm_parameter.checkout_fault_flag.name
  fault_flag_param_arn       = aws_ssm_parameter.checkout_fault_flag.arn

  drill_safety_concurrency = var.drill_safety_concurrency
  drill_daily_limit        = var.drill_daily_limit
  fis_slow_poll_seconds    = var.fis_slow_poll_seconds
}

locals {
  # null when the drill is off: checkout then gets no layer, env or S3 read.
  checkout_fis = try(module.drill[0].checkout_fis, null)
}
