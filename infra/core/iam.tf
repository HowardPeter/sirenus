# --- IAM -----------------------------------------------------------------------
# One role per Lambda: own logs, plus what docs/briefs/m3-escalation-engine-infra.md §3,
# docs/briefs/m4-voice-operator-infra.md §4 and docs/briefs/m7-control-room-infra.md §9 list.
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
  #checkov:skip=CKV_AWS_356:Same for task-token actions, logs:GetQueryResults/StopQuery/DescribeLogGroups and cloudtrail:LookupEvents: they only accept "*".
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

  # --- M6 light publishers: the signal topic only. RetainPublish is required for the retain flag.
  # The endpoint comes from env (IOT_DATA_ENDPOINT), so no iot:DescribeEndpoint at runtime.
  dynamic "statement" {
    for_each = contains(local.light_publishers, each.key) ? [1] : []
    content {
      sid       = "PublishLightState"
      actions   = ["iot:Publish", "iot:RetainPublish"]
      resources = [local.signal_topic_arn]
    }
  }

  # --- M7 web table ---
  dynamic "statement" {
    for_each = contains(keys(local.web_table_actions), each.key) ? [1] : []
    content {
      sid       = "WebTableItems"
      actions   = local.web_table_actions[each.key]
      resources = [aws_dynamodb_table.web.arn]
    }
  }

  # --- M7 web-read: incident list ---
  dynamic "statement" {
    for_each = each.key == "web-read" ? [1] : []
    content {
      sid       = "QueryIncidentList"
      actions   = ["dynamodb:Query"]
      resources = ["${aws_dynamodb_table.main.arn}/index/${local.incidents_gsi_name}"]
    }
  }

  # --- M7 web-context: own account and region only (OSS limit) ---
  dynamic "statement" {
    for_each = each.key == "web-context" ? [1] : []
    content {
      sid       = "ReadAlarmTags"
      actions   = ["cloudwatch:ListTagsForResource"]
      resources = ["arn:${data.aws_partition.current.partition}:cloudwatch:${var.region}:${data.aws_caller_identity.current.account_id}:alarm:*"]
    }
  }

  dynamic "statement" {
    for_each = each.key == "web-context" ? [1] : []
    content {
      sid       = "StartLogQueries"
      actions   = ["logs:StartQuery"]
      resources = ["arn:${data.aws_partition.current.partition}:logs:${var.region}:${data.aws_caller_identity.current.account_id}:log-group:*"]
    }
  }

  dynamic "statement" {
    for_each = each.key == "web-context" ? [1] : []
    content {
      sid = "ReadContextNoResourceLevel"
      actions = [
        "cloudtrail:LookupEvents",
        "logs:DescribeLogGroups",
        "logs:GetQueryResults",
        "logs:StopQuery",
      ]
      resources = ["*"]
    }
  }

  # --- M7 ws-push ---
  dynamic "statement" {
    for_each = each.key == "ws-push" ? [1] : []
    content {
      sid       = "ReadIncidentStream"
      actions   = ["dynamodb:DescribeStream", "dynamodb:GetRecords", "dynamodb:GetShardIterator"]
      resources = [aws_dynamodb_table.main.stream_arn]
    }
  }

  # Lambda checks ListStreams when the event source mapping is created.
  dynamic "statement" {
    for_each = each.key == "ws-push" ? [1] : []
    content {
      sid       = "ListIncidentStreams"
      actions   = ["dynamodb:ListStreams"]
      resources = ["${aws_dynamodb_table.main.arn}/stream/*"]
    }
  }

  dynamic "statement" {
    for_each = each.key == "ws-push" ? [1] : []
    content {
      sid       = "PostToConnections"
      actions   = ["execute-api:ManageConnections"]
      resources = ["${aws_apigatewayv2_api.ws.execution_arn}/${local.ws_stage_name}/POST/@connections/*"]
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

# --- M7 Control room: API Gateway account role ---------------------------------
# Used by aws_api_gateway_account.this (api_gateway.tf) for the WebSocket access logs.

data "aws_iam_policy_document" "api_gateway_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["apigateway.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "api_gateway_logs" {
  count = var.manage_api_gateway_account ? 1 : 0

  name                 = "${local.name_prefix}-api-gateway-logs"
  description          = "API Gateway account role: writes WebSocket access logs to CloudWatch Logs."
  assume_role_policy   = data.aws_iam_policy_document.api_gateway_trust.json
  permissions_boundary = var.workload_boundary_arn # null = no boundary

  tags = { Name = "${local.name_prefix}-api-gateway-logs" }
}

resource "aws_iam_role_policy_attachment" "api_gateway_logs" {
  count = var.manage_api_gateway_account ? 1 : 0

  role       = aws_iam_role.api_gateway_logs[0].name
  policy_arn = "arn:${data.aws_partition.current.partition}:iam::aws:policy/service-role/AmazonAPIGatewayPushToCloudWatchLogs"
}
