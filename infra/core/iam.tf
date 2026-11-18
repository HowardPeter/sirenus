# --- IAM -----------------------------------------------------------------------
# One role per Lambda: own logs, plus what docs/briefs/m3-escalation-engine-infra.md §3 and
# docs/briefs/m4-voice-operator-infra.md §4 list.
# One role for the state machine: invoke the three step functions, deliver logs.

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
  #checkov:skip=CKV_AWS_111:SendTaskSuccess/SendTaskFailure take a task token and support no resource-level permissions.
  #checkov:skip=CKV_AWS_356:Same: task-token actions only accept "*".
  for_each = local.functions

  statement {
    sid       = "WriteOwnLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.fn[each.key].arn}:*"]
  }

  dynamic "statement" {
    for_each = length(each.value.ddb_actions) > 0 ? [1] : []
    content {
      sid       = "TableItems"
      actions   = each.value.ddb_actions
      resources = [aws_dynamodb_table.main.arn]
    }
  }

  # --- adapter ---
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

  # --- ingest: open starts, resolve stops (a stop on a finished execution is a no-op) ---
  dynamic "statement" {
    for_each = each.key == "ingest" ? [1] : []
    content {
      sid       = "StartEscalation"
      actions   = ["states:StartExecution"]
      resources = [local.state_machine_arn]
    }
  }

  dynamic "statement" {
    for_each = each.key == "ingest" ? [1] : []
    content {
      sid       = "StopEscalation"
      actions   = ["states:StopExecution"]
      resources = [local.execution_arn_pattern]
    }
  }

  # --- task tokens ---
  dynamic "statement" {
    for_each = each.key == "ack-api" ? [1] : []
    content {
      sid       = "ReleaseWaitOnAck"
      actions   = ["states:SendTaskSuccess"]
      resources = ["*"]
    }
  }

  dynamic "statement" {
    for_each = each.key == "notify-call" ? [1] : []
    content {
      sid       = "FailWaitNamedError"
      actions   = ["states:SendTaskFailure"]
      resources = ["*"]
    }
  }

  # --- M4 notify-call: real call config + start ---
  # One GetParameters call with decryption reads the roster number and the four Connect/voice
  # values. The SecureStrings use the AWS managed key alias/aws/ssm, so no kms:Decrypt grant is
  # needed; add one (on that key only) only if they move to a customer managed key.
  dynamic "statement" {
    for_each = each.key == "notify-call" ? [1] : []
    content {
      sid     = "ReadCallConfig"
      actions = ["ssm:GetParameters", "ssm:GetParameter"]
      resources = [
        for name in concat(
          values(local.roster_phone_params),
          values(local.connect_params),
          [local.source_number_param],
        ) : "arn:${data.aws_partition.current.partition}:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:parameter${name}"
      ]
    }
  }

  dynamic "statement" {
    for_each = each.key == "notify-call" ? [1] : []
    content {
      sid       = "StartOperatorCall"
      actions   = ["connect:StartOutboundVoiceContact"]
      resources = ["${data.aws_connect_instance.this.arn}/contact/*"]
    }
  }

  # --- M4 operator-flow-ack: ack route only ---
  dynamic "statement" {
    for_each = each.key == "operator-flow-ack" ? [1] : []
    content {
      sid       = "InvokeAckRouteOnly"
      actions   = ["execute-api:Invoke"]
      resources = ["${aws_apigatewayv2_api.core.execution_arn}/${aws_apigatewayv2_stage.default.name}/POST/${local.ack_path}"]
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

# --- State machine execution role ----------------------------------------------

data "aws_iam_policy_document" "sfn_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["states.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

data "aws_iam_policy_document" "sfn" {
  #checkov:skip=CKV_AWS_111:CloudWatch Logs delivery actions support only "*" (Step Functions logging docs).
  #checkov:skip=CKV_AWS_356:Same: log delivery actions only accept "*".
  statement {
    sid     = "InvokeStepFunctions"
    actions = ["lambda:InvokeFunction"]
    resources = flatten([
      for k in local.step_functions : [
        aws_lambda_function.fn[k].arn,
        "${aws_lambda_function.fn[k].arn}:*",
      ]
    ])
  }

  statement {
    sid = "LogDelivery"
    actions = [
      "logs:CreateLogDelivery",
      "logs:GetLogDelivery",
      "logs:UpdateLogDelivery",
      "logs:DeleteLogDelivery",
      "logs:ListLogDeliveries",
      "logs:PutResourcePolicy",
      "logs:DescribeResourcePolicies",
      "logs:DescribeLogGroups",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role" "sfn" {
  name                 = "${local.name_prefix}-escalation-sfn"
  description          = "Execution role for the escalation state machine."
  assume_role_policy   = data.aws_iam_policy_document.sfn_trust.json
  permissions_boundary = var.workload_boundary_arn # null = no boundary

  tags = { Name = "${local.name_prefix}-escalation-sfn" }
}

resource "aws_iam_role_policy" "sfn" {
  name   = "${local.name_prefix}-escalation-sfn"
  role   = aws_iam_role.sfn.id
  policy = data.aws_iam_policy_document.sfn.json
}
