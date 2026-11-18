# M2 Detection (cloudwatch-adapter) + M3 Escalation (ingest, ack-api, step functions) + M4 Operator (operator-flow-ack).
# Build first (outside Terraform): cd services && npm ci && npm run build

# --- Code --------------------------------------------------------------------

data "archive_file" "fn" {
  for_each = local.functions

  type        = "zip"
  source_file = "${local.dist_dir}/${each.key}.mjs"
  output_path = "${path.module}/.build/${each.key}.zip"

  lifecycle {
    precondition {
      condition     = fileexists("${local.dist_dir}/${each.key}.mjs")
      error_message = "services/dist/${each.key}.mjs is missing. Build first: cd services && npm ci && npm run build"
    }
  }
}

# --- Functions -----------------------------------------------------------------

resource "aws_lambda_function" "fn" {
  #checkov:skip=CKV_AWS_117:Calls only the public API Gateway endpoint; a VPC would add a NAT for nothing.
  #checkov:skip=CKV_AWS_116:Adapter uses an async on-failure destination (SQS) instead of a DLQ; ingest is invoked synchronously by API Gateway.
  #checkov:skip=CKV_AWS_272:Code signing is out of scope for the hackathon.
  #checkov:skip=CKV_AWS_173:Env holds only URLs, names, ARNs and wait seconds, no secrets; AWS-managed key is enough.
  #checkov:skip=CKV_AWS_50:X-Ray is not used; the golden-path script times via log lines.
  #checkov:skip=CKV_AWS_115:Account concurrency limit is too low to reserve.
  for_each = local.functions

  function_name    = "${local.name_prefix}-${each.key}"
  description      = each.value.description
  role             = aws_iam_role.fn[each.key].arn
  runtime          = "nodejs22.x"
  handler          = "${each.key}.handler"
  architectures    = ["arm64"]
  filename         = data.archive_file.fn[each.key].output_path
  source_code_hash = data.archive_file.fn[each.key].output_base64sha256
  timeout          = each.value.timeout_s
  memory_size      = each.value.memory_mb

  # Env per function in local.functions. No phone number, Connect value or secret.
  dynamic "environment" {
    for_each = length(each.value.env) > 0 ? [1] : []
    content {
      variables = each.value.env
    }
  }

  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.fn[each.key].name
  }

  tags = { Name = "${local.name_prefix}-${each.key}" }

  depends_on = [aws_iam_role_policy.fn]
}

# --- Adapter async delivery ------------------------------------------------------
# The adapter throws only after 2 failed in-process attempts, so a throw always merits a retry.
# After Lambda's 2 async retries (or 300 s), the event lands in this queue so a lost page is visible.
resource "aws_lambda_function_event_invoke_config" "adapter" {
  function_name                = aws_lambda_function.fn["cloudwatch-adapter"].function_name
  maximum_retry_attempts       = 2
  maximum_event_age_in_seconds = 300

  destination_config {
    on_failure {
      destination = aws_sqs_queue.adapter_failures.arn
    }
  }

  depends_on = [aws_iam_role_policy.fn]
}