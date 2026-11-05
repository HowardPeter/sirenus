# The ceiling for every role the deploy role creates. It grants nothing alone.
# It has no IAM write actions except PassRole, so a workload cannot escalate.
data "aws_iam_policy_document" "workload_boundary" {
  #checkov:skip=CKV_AWS_356:A boundary is a ceiling, not a grant; each role's own policy narrows it.
  #checkov:skip=CKV_AWS_111:A boundary is a ceiling, not a grant; each role's own policy narrows it.
  #checkov:skip=CKV_AWS_109:A boundary is a ceiling, not a grant; each role's own policy narrows it.
  statement {
    sid       = "ProjectData"
    actions   = ["dynamodb:*"]
    resources = local.dynamodb_tables
  }

  statement {
    sid       = "ProjectFunctions"
    actions   = ["lambda:InvokeFunction", "lambda:GetFunction", "lambda:GetFunctionConfiguration", "lambda:UpdateFunctionConfiguration"]
    resources = local.lambda_functions
  }

  statement {
    sid       = "ProjectStateMachines"
    actions   = ["states:*"]
    resources = local.state_machines
  }

  statement {
    sid       = "TaskTokens" # These actions have no resource-level scope.
    actions   = ["states:SendTaskSuccess", "states:SendTaskFailure", "states:SendTaskHeartbeat"]
    resources = ["*"]
  }

  statement {
    sid       = "ProjectSchedules"
    actions   = ["scheduler:*"]
    resources = local.schedules
  }

  statement {
    sid       = "PassProjectRoles"
    actions   = ["iam:PassRole"]
    resources = local.iam_roles

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["scheduler.amazonaws.com", "states.amazonaws.com", "fis.amazonaws.com"]
    }
  }

  statement {
    sid       = "ProjectParameters"
    actions   = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath"]
    resources = local.ssm_parameters
  }

  statement {
    sid       = "SecureStringsViaSsmOnly"
    actions   = ["kms:Decrypt"]
    resources = ["arn:aws:kms:*:${local.account_id}:key/*"]

    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = [for r in local.allowed_regions : "ssm.${r}.amazonaws.com"]
    }
  }

  statement {
    sid = "Beacon"
    actions = [
      "iot:Publish",
      "iot:Connect",
      "iot:Subscribe",
      "iot:Receive",
      "iot:GetThingShadow",
      "iot:UpdateThingShadow",
      "iot:DescribeEndpoint",
    ]
    resources = ["*"]
  }

  statement {
    sid = "Operator"
    actions = [
      "connect:StartOutboundVoiceContact",
      "connect:StopContact",
      "connect:DescribeContact",
      "connect:GetContactAttributes",
      "polly:SynthesizeSpeech",
    ]
    resources = ["*"]
  }

  statement {
    sid       = "Drills"
    actions   = ["fis:StartExperiment", "fis:StopExperiment", "fis:GetExperiment", "fis:GetExperimentTemplate", "fis:ListExperiments", "fis:ListExperimentTemplates", "fis:TagResource", "tag:GetResources"]
    resources = ["*"]
  }

  statement {
    sid       = "WebSocketAndAuth"
    actions   = ["execute-api:ManageConnections", "execute-api:Invoke", "cognito-idp:Get*", "cognito-idp:List*", "cognito-idp:Describe*"]
    resources = ["*"]
  }

  statement {
    sid = "Observability"
    actions = [
      "logs:*",
      "cloudwatch:Describe*",
      "cloudwatch:Get*",
      "cloudwatch:List*",
      "cloudwatch:PutMetricData",
      "cloudtrail:LookupEvents",
      "xray:PutTraceSegments",
      "xray:PutTelemetryRecords",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_policy" "workload_boundary" {
  name        = "${var.project_name}-workload-boundary"
  description = "Permissions boundary required on every role the deploy role creates."
  policy      = data.aws_iam_policy_document.workload_boundary.json
}
