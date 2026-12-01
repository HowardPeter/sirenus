# --- drill-api, drill-worker, operator-audio ---------------------------------------------------
# Built by `cd demo-harness && npm ci && npm run build` (scenario JSON inlined, AWS SDK bundled).

data "archive_file" "fn" {
  for_each = local.functions

  type        = "zip"
  source_file = "${var.dist_dir}/${each.key}.mjs"
  output_path = "${var.build_dir}/${each.key}.zip"

  lifecycle {
    precondition {
      condition     = fileexists("${var.dist_dir}/${each.key}.mjs")
      error_message = "demo-harness/dist/${each.key}.mjs is missing. Build first: cd demo-harness && npm ci && npm run build"
    }
  }
}

locals {
  fn_env = {
    "drill-api" = {
      DRILL_TABLE       = aws_dynamodb_table.drill.name
      STATE_MACHINE_ARN = local.state_machine_arn
      PAGE_ALARMS       = jsonencode(var.page_alarms)
      DRILL_DAILY_LIMIT = tostring(var.drill_daily_limit)
      VOICE_PARAM       = local.voice_param_name
    }
    "drill-worker" = {
      DRILL_TABLE            = aws_dynamodb_table.drill.name
      PAGE_ALARMS            = jsonencode(var.page_alarms)
      SAFETY_ALARM_NAME      = aws_cloudwatch_metric_alarm.safety.alarm_name
      LOADGEN_SCHEDULE_NAME  = var.loadgen_schedule_name
      LOADGEN_SCHEDULE_GROUP = var.loadgen_schedule_group
      LOADGEN_FUNCTION_ARN   = var.loadgen_function_arn
      FAULT_FLAG_PARAM       = var.fault_flag_param_name
      FIS_TEMPLATES          = jsonencode(local.fis_template_ids)
    }
    "operator-audio" = {
      TABLE_NAME  = var.core.table_name # Core incidents table, read only.
      VOICE_PARAM = local.voice_param_name
    }
  }

  fis_template_ids = { for id, t in aws_fis_experiment_template.scenario : id => t.id }
}

resource "aws_lambda_function" "fn" {
  #checkov:skip=CKV_AWS_117:Calls AWS APIs only; a VPC would add NAT or endpoints for nothing.
  #checkov:skip=CKV_AWS_116:drill-api and operator-audio are synchronous; drill-worker failures are caught by the state machine.
  #checkov:skip=CKV_AWS_272:Code signing is out of scope for the demo app.
  #checkov:skip=CKV_AWS_173:Env vars hold names and ARNs only; AWS-managed key is enough.
  #checkov:skip=CKV_AWS_50:X-Ray would need permissions beyond the brief.
  #checkov:skip=CKV_AWS_115:No reserved concurrency: the account limit is too low (as for the other demo Lambdas).
  for_each = local.functions

  function_name    = "${var.name_prefix}-${each.key}"
  description      = each.value.description
  role             = aws_iam_role.fn[each.key].arn
  runtime          = "nodejs22.x"
  handler          = "${each.key}.handler"
  architectures    = ["arm64"]
  filename         = data.archive_file.fn[each.key].output_path
  source_code_hash = data.archive_file.fn[each.key].output_base64sha256
  timeout          = each.value.timeout
  memory_size      = each.value.memory_mb

  environment {
    variables = local.fn_env[each.key]
  }

  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.drill[each.key].name
  }

  tags = merge(var.tags, { Name = "${var.name_prefix}-${each.key}" })

  depends_on = [aws_iam_role_policy.fn, aws_iam_service_linked_role.fis]
}
