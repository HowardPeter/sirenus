# --- IAM: one role per function, plus the state machine ------------------------

data "aws_iam_policy_document" "lambda_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

locals {
  fis_template_arns = [
    for t in aws_fis_experiment_template.scenario :
    "arn:${local.partition}:fis:${local.region}:${local.account_id}:experiment-template/${t.id}"
  ]
  fis_experiment_arns = "arn:${local.partition}:fis:${local.region}:${local.account_id}:experiment/*"
  # CloudWatch authorizes DescribeAlarms against alarm:* even when AlarmNames names one alarm
  # (CloudTrail 2026-11-29: AccessDenied on "...:alarm:*" with a per-alarm grant).
  describe_alarms_arn = "arn:${local.partition}:cloudwatch:${local.region}:${local.account_id}:alarm:*"
  loadgen_schedule_arn = join(":", [
    "arn:${local.partition}:scheduler:${local.region}:${local.account_id}",
    "schedule/${var.loadgen_schedule_group}/${var.loadgen_schedule_name}",
  ])
}

data "aws_iam_policy_document" "drill_api" {
  #checkov:skip=CKV_AWS_356:polly:SynthesizeSpeech on * (lexicon ARNs only; the intro uses no lexicon).
  statement {
    sid       = "WriteOwnLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.drill["drill-api"].arn}:*"]
  }

  statement {
    sid       = "DrillTable"
    actions   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:Query", "dynamodb:DeleteItem"]
    resources = [aws_dynamodb_table.drill.arn]
  }

  statement {
    sid       = "StartRun"
    actions   = ["states:StartExecution"]
    resources = [local.state_machine_arn]
  }

  statement {
    sid       = "ReadPageAlarm"
    actions   = ["cloudwatch:DescribeAlarms"]
    resources = [local.describe_alarms_arn]
  }

  statement {
    sid       = "IntroAudio"
    actions   = ["polly:SynthesizeSpeech"]
    resources = ["*"] # No resource-level support.
  }

  statement {
    sid       = "ReadVoiceConfig"
    actions   = ["ssm:GetParameter"]
    resources = [local.voice_param_arn]
  }
}

data "aws_iam_policy_document" "drill_worker" {
  statement {
    sid       = "WriteOwnLogs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.drill["drill-worker"].arn}:*"]
  }

  # No PutItem: the worker only updates attributes of existing items (design "Overview").
  statement {
    sid       = "DrillTable"
    actions   = ["dynamodb:GetItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem"]
    resources = [aws_dynamodb_table.drill.arn]
  }

  statement {
    sid       = "LoadgenSwitch"
    actions   = ["scheduler:GetSchedule", "scheduler:UpdateSchedule"]
    resources = [local.loadgen_schedule_arn]
  }

  # Begin kicks the load gen once (async) so traffic starts at once, not at the next minute tick.
  statement {
    sid       = "KickLoadgen"
    actions   = ["lambda:InvokeFunction"]
    resources = [var.loadgen_function_arn]
  }

  # UpdateSchedule resends the whole target, including its role.
  statement {
    sid       = "PassLoadgenSchedulerRole"
    actions   = ["iam:PassRole"]
    resources = [var.loadgen_scheduler_role_arn]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["scheduler.amazonaws.com"]
    }
  }

  dynamic "statement" {
    for_each = length(local.fis_template_arns) > 0 ? [1] : []
    content {
      sid       = "StartDrillExperiments"
      actions   = ["fis:StartExperiment"]
      resources = concat(local.fis_template_arns, [local.fis_experiment_arns])
    }
  }

  # The run id is the clientToken and a tag on the experiment.
  statement {
    sid       = "ManageExperiments"
    actions   = ["fis:StopExperiment", "fis:GetExperiment", "fis:TagResource"]
    resources = [local.fis_experiment_arns]
  }

  # Cleanup finds the run's experiment by tag when no id was stored.
  statement {
    sid       = "ListExperiments"
    actions   = ["fis:ListExperiments"]
    resources = ["*"] # No resource-level support.
  }

  statement {
    sid       = "PassFisRole"
    actions   = ["iam:PassRole"]
    resources = [aws_iam_role.fis.arn]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["fis.amazonaws.com"]
    }
  }

  statement {
    sid       = "FaultFlag"
    actions   = ["ssm:GetParameter", "ssm:PutParameter"]
    resources = [var.fault_flag_param_arn]
  }

  statement {
    sid       = "ReadAlarms"
    actions   = ["cloudwatch:DescribeAlarms"]
    resources = [local.describe_alarms_arn]
  }
}

locals {
  fn_policies = {
    "drill-api"    = data.aws_iam_policy_document.drill_api.json
    "drill-worker" = data.aws_iam_policy_document.drill_worker.json
  }
}

resource "aws_iam_role" "fn" {
  for_each = local.functions

  name                 = "${var.name_prefix}-${each.key}"
  description          = "Runtime role for the ${each.key} Lambda (Nightmare Drill)."
  assume_role_policy   = data.aws_iam_policy_document.lambda_trust.json
  permissions_boundary = var.workload_boundary_arn

  tags = merge(var.tags, { Name = "${var.name_prefix}-${each.key}" })
}

resource "aws_iam_role_policy" "fn" {
  for_each = local.functions

  name   = "${var.name_prefix}-${each.key}"
  role   = aws_iam_role.fn[each.key].id
  policy = local.fn_policies[each.key]
}

# --- State machine role --------------------------------------------------------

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
      values   = [local.account_id]
    }
  }
}

data "aws_iam_policy_document" "sfn" {
  statement {
    sid     = "InvokeWorkerOnly"
    actions = ["lambda:InvokeFunction"]
    resources = [
      aws_lambda_function.fn["drill-worker"].arn,
      "${aws_lambda_function.fn["drill-worker"].arn}:*",
    ]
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
    resources = ["*"] # Log delivery actions have no resource-level support.
  }
}

resource "aws_iam_role" "sfn" {
  name                 = "${var.name_prefix}-drill-sfn"
  description          = "Assumed by the Nightmare Drill state machine to invoke drill-worker."
  assume_role_policy   = data.aws_iam_policy_document.sfn_trust.json
  permissions_boundary = var.workload_boundary_arn

  tags = merge(var.tags, { Name = "${var.name_prefix}-drill-sfn" })
}

resource "aws_iam_role_policy" "sfn" {
  name   = "${var.name_prefix}-drill-sfn"
  role   = aws_iam_role.sfn.id
  policy = data.aws_iam_policy_document.sfn.json
}
