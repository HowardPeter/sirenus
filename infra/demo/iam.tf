# --- IAM -----------------------------------------------------------------------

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
    for_each = each.key == "checkout" ? [1] : []
    content {
      sid       = "ReadFaultFlag"
      actions   = ["ssm:GetParameter"]
      resources = [aws_ssm_parameter.checkout_fault_flag.arn]
    }
  }
}

resource "aws_iam_role" "fn" {
  for_each = local.functions

  name                 = "${local.name_prefix}-${each.key}"
  description          = "Runtime role for the ${each.key} demo Lambda."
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

# M8: checkout reads the FIS extension's config (FisConfigs/ in the drill's bucket). Policy from the
# drill module; absent when drill_enabled = false.
resource "aws_iam_role_policy" "checkout_fis" {
  count = var.drill_enabled ? 1 : 0

  name   = "${local.name_prefix}-checkout-fis"
  role   = aws_iam_role.fn["checkout"].id
  policy = local.checkout_fis.s3_read_policy_json
}

# --- LOAD GENERATOR ------------------------------------------------------------
# Execution role: own logs only (no SSM, no lambda:InvokeFunction, no other AWS access).

data "aws_iam_policy_document" "loadgen" {
  statement {
    sid       = "WriteOwnLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.loadgen.arn}:*"]
  }
}

resource "aws_iam_role" "loadgen" {
  name                 = "${local.name_prefix}-loadgen"
  description          = "Runtime role for the demo load generator Lambda (logs only)."
  assume_role_policy   = data.aws_iam_policy_document.lambda_trust.json
  permissions_boundary = var.workload_boundary_arn # null = no boundary

  tags = { Name = "${local.name_prefix}-loadgen" }
}

resource "aws_iam_role_policy" "loadgen" {
  name   = "${local.name_prefix}-loadgen"
  role   = aws_iam_role.loadgen.id
  policy = data.aws_iam_policy_document.loadgen.json
}

# Scheduler role: assumed by EventBridge Scheduler (event_bridge.tf) to invoke the load generator only.

data "aws_caller_identity" "current" {}

data "aws_iam_policy_document" "loadgen_scheduler_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

data "aws_iam_policy_document" "loadgen_scheduler" {
  statement {
    sid       = "InvokeLoadgenOnly"
    actions   = ["lambda:InvokeFunction"]
    resources = [aws_lambda_function.loadgen.arn, "${aws_lambda_function.loadgen.arn}:*"]
  }
}

resource "aws_iam_role" "loadgen_scheduler" {
  name                 = "${local.name_prefix}-loadgen-scheduler"
  description          = "Assumed by EventBridge Scheduler to invoke the demo load generator only."
  assume_role_policy   = data.aws_iam_policy_document.loadgen_scheduler_trust.json
  permissions_boundary = var.workload_boundary_arn # null = no boundary

  tags = { Name = "${local.name_prefix}-loadgen-scheduler" }
}

resource "aws_iam_role_policy" "loadgen_scheduler" {
  name   = "${local.name_prefix}-loadgen-scheduler"
  role   = aws_iam_role.loadgen_scheduler.id
  policy = data.aws_iam_policy_document.loadgen_scheduler.json
}
