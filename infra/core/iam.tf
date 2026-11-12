# --- IAM -----------------------------------------------------------------------
# One role per Lambda. ingest: own logs only. adapter: own logs, invoke the one
# ingest route, and send to its on-failure queue.

data "aws_iam_policy_document" "lambda_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "fn" {
  for_each = local.functions

  statement {
    sid       = "WriteOwnLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.fn[each.key].arn}:*"]
  }

  dynamic "statement" {
    for_each = each.key == "cloudwatch-adapter" ? [1] : []
    content {
      sid       = "InvokeIngestRouteOnly"
      actions   = ["execute-api:Invoke"]
      resources = ["${aws_apigatewayv2_api.core.execution_arn}/${aws_apigatewayv2_stage.default.name}/POST/${local.ingest_path}"]
    }
  }

  dynamic "statement" {
    for_each = each.key == "cloudwatch-adapter" ? [1] : []
    content {
      sid       = "SendToOnFailureQueue"
      actions   = ["sqs:SendMessage"]
      resources = [aws_sqs_queue.adapter_failures.arn]
    }
  }
}

resource "aws_iam_role" "fn" {
  for_each = local.functions

  name                 = "${local.name_prefix}-${each.key}"
  description          = "Runtime role for the ${each.key} core Lambda."
  assume_role_policy   = data.aws_iam_policy_document.lambda_trust.json
  permissions_boundary = var.workload_boundary_arn # null = no boundary

  tags = { Name = "${local.name_prefix}-${each.key}" }
}

resource "aws_iam_role_policy" "fn" {
  for_each = local.functions

  name   = "${local.name_prefix}-${each.key}"
  role   = aws_iam_role.fn[each.key].id
  policy = data.aws_iam_policy_document.fn[each.key].json
}
