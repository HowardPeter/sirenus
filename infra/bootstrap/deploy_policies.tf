# How least privilege works here:
#
# - Everything the role may touch is named <project>-<env>-*. The role itself
#   (<project>-ci-deploy), the boundary and the state bucket (<project>-tf-state-*)
#   do not match that pattern, so the role cannot change them.
# - Roles it creates must carry the workload boundary, which caps them. That
#   stops the role granting itself or a workload more than the boundary allows.
# - Terraform needs most actions of each resource type, so actions are
#   service-wide where the resource is name-scoped, and listed where it is not.
#   Statements on "*" exist only where the service has no name-based ARN.

locals {
  account_id       = "430118860011"
  state_bucket_arn = "arn:aws:s3:::sirenus-tf-state-430118860011-ap-southeast-1-an"
  environments     = ["dev", "demo"]
  allowed_regions  = ["ap-southeast-1", "us-east-1"] # Core and state, plus Connect and Polly.
  names            = [for env in local.environments : "${var.project_name}-${env}-*"]

  iam_roles    = [for n in local.names : "arn:aws:iam::${local.account_id}:role/${n}"]
  iam_policies = [for n in local.names : "arn:aws:iam::${local.account_id}:policy/${n}"]

  ssm_parameters = [
    for env in local.environments :
    "arn:aws:ssm:*:${local.account_id}:parameter/${var.project_name}/${env}/*"
  ]

  # Regional ARNs for one service, one entry per name pattern.
  lambda_functions = [for n in local.names : "arn:aws:lambda:*:${local.account_id}:function:${n}"]
  dynamodb_tables = flatten([for n in local.names : [
    "arn:aws:dynamodb:*:${local.account_id}:table/${n}",
    "arn:aws:dynamodb:*:${local.account_id}:table/${n}/*",
  ]])
  state_machines = flatten([for n in local.names : [
    "arn:aws:states:*:${local.account_id}:stateMachine:${n}",
    "arn:aws:states:*:${local.account_id}:execution:${n}:*",
  ]])
  schedules = flatten([for n in local.names : [
    "arn:aws:scheduler:*:${local.account_id}:schedule/*/${n}",
    "arn:aws:scheduler:*:${local.account_id}:schedule-group/${n}",
  ]])
}

# --- Terraform state ---------------------------------------------------------

data "aws_iam_policy_document" "deploy_state" {
  statement {
    sid       = "ListStateBucket"
    actions   = ["s3:ListBucket"]
    resources = [local.state_bucket_arn]
  }

  # core/ and demo/ are the stack keys in the backend blocks; env:/ is where
  # Terraform workspaces store them. bootstrap/ is deliberately left out.
  statement {
    sid     = "ReadWriteStackState"
    actions = ["s3:GetObject", "s3:PutObject"]
    resources = [
      "${local.state_bucket_arn}/core/*",
      "${local.state_bucket_arn}/demo/*",
      "${local.state_bucket_arn}/env:/*",
    ]
  }

  statement {
    sid     = "ReleaseStateLock"
    actions = ["s3:DeleteObject"]
    resources = [
      "${local.state_bucket_arn}/core/*.tflock",
      "${local.state_bucket_arn}/demo/*.tflock",
      "${local.state_bucket_arn}/env:/*.tflock",
    ]
  }

  statement {
    sid       = "DenyOtherRegions" # A deny in any attached policy covers the whole role.
    effect    = "Deny"
    actions   = ["*"]
    resources = ["*"]

    condition {
      test     = "StringNotEquals"
      variable = "aws:RequestedRegion"
      values   = local.allowed_regions
    }
  }
}

# --- IAM: guarded by the permissions boundary --------------------------------

data "aws_iam_policy_document" "deploy_iam" {
  statement {
    sid = "ReadWorkloadIam"
    actions = [
      "iam:GetRole",
      "iam:GetRolePolicy",
      "iam:ListRolePolicies",
      "iam:ListAttachedRolePolicies",
      "iam:ListInstanceProfilesForRole",
      "iam:ListRoleTags",
      "iam:GetPolicy",
      "iam:GetPolicyVersion",
      "iam:ListPolicyVersions",
      "iam:ListPolicyTags",
    ]
    resources = concat(local.iam_roles, local.iam_policies)
  }

  statement {
    sid = "ChangeRolesOnlyWithBoundary"
    actions = [
      "iam:CreateRole",
      "iam:PutRolePermissionsBoundary",
      "iam:PutRolePolicy",
      "iam:DeleteRolePolicy",
      "iam:AttachRolePolicy",
      "iam:DetachRolePolicy",
    ]
    resources = local.iam_roles

    condition {
      test     = "StringEquals"
      variable = "iam:PermissionsBoundary"
      values   = [aws_iam_policy.workload_boundary.arn]
    }
  }

  # iam:DeleteRolePermissionsBoundary is deliberately absent.
  statement {
    sid = "MaintainWorkloadRoles"
    actions = [
      "iam:DeleteRole",
      "iam:UpdateRole",
      "iam:UpdateRoleDescription",
      "iam:UpdateAssumeRolePolicy",
      "iam:TagRole",
      "iam:UntagRole",
    ]
    resources = local.iam_roles
  }

  statement {
    sid = "MaintainWorkloadPolicies"
    actions = [
      "iam:CreatePolicy",
      "iam:DeletePolicy",
      "iam:CreatePolicyVersion",
      "iam:DeletePolicyVersion",
      "iam:SetDefaultPolicyVersion",
      "iam:TagPolicy",
      "iam:UntagPolicy",
    ]
    resources = local.iam_policies
  }

  statement {
    sid       = "PassWorkloadRolesToStackServices"
    actions   = ["iam:PassRole"]
    resources = local.iam_roles

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values = [
        "lambda.amazonaws.com",
        "states.amazonaws.com",
        "events.amazonaws.com",
        "scheduler.amazonaws.com",
        "fis.amazonaws.com",
        "apigateway.amazonaws.com",
      ]
    }
  }

  statement {
    sid       = "ServiceLinkedRolesForStackServices"
    actions   = ["iam:CreateServiceLinkedRole"]
    resources = ["*"]

    condition {
      test     = "StringEquals"
      variable = "iam:AWSServiceName"
      values = [
        "fis.amazonaws.com",
        "ops.apigateway.amazonaws.com",
      ]
    }
  }
}

# --- Compute, orchestration, data, observability -----------------------------

data "aws_iam_policy_document" "deploy_compute" {
  #checkov:skip=CKV_AWS_356:Statements on * are for services with no name-based ARN; see the header comment.
  #checkov:skip=CKV_AWS_109:Log delivery and API Gateway have no name-based ARN.
  #checkov:skip=CKV_AWS_111:Log delivery and API Gateway have no name-based ARN.
  #checkov:skip=CKV_AWS_108:Read-only statement covers metadata, not data.
  statement {
    sid     = "Lambda"
    actions = ["lambda:*"]
    resources = concat(
      local.lambda_functions,
      [for f in local.lambda_functions : "${f}:*"],
      [for n in local.names : "arn:aws:lambda:*:${local.account_id}:layer:${n}"],
      [for n in local.names : "arn:aws:lambda:*:${local.account_id}:layer:${n}:*"],
    )
  }

  statement {
    sid       = "LambdaEventSourceMappings"
    actions   = ["lambda:*EventSourceMapping*", "lambda:GetAccountSettings", "lambda:ListFunctions"]
    resources = ["*"]
  }

  statement {
    sid       = "StepFunctions"
    actions   = ["states:*"]
    resources = local.state_machines
  }

  statement {
    sid       = "StepFunctionsAccountWide"
    actions   = ["states:ListStateMachines", "states:ValidateStateMachineDefinition"]
    resources = ["*"]
  }

  statement {
    sid       = "DynamoDb"
    actions   = ["dynamodb:*"]
    resources = local.dynamodb_tables
  }

  statement {
    sid       = "ApiGateway"
    actions   = ["apigateway:*"]
    resources = ["arn:aws:apigateway:*::/*"]
  }

  statement {
    sid     = "EventBridge"
    actions = ["events:*"]
    resources = flatten([for n in local.names : [
      "arn:aws:events:*:${local.account_id}:rule/${n}",
      "arn:aws:events:*:${local.account_id}:rule/*/${n}",
    ]])
  }

  statement {
    sid       = "Scheduler"
    actions   = ["scheduler:*"]
    resources = local.schedules
  }

  statement {
    sid     = "CloudWatch"
    actions = ["cloudwatch:*"]
    resources = flatten([for n in local.names : [
      "arn:aws:cloudwatch:*:${local.account_id}:alarm:${n}",
      "arn:aws:cloudwatch::${local.account_id}:dashboard/${n}",
    ]])
  }

  statement {
    sid     = "Logs"
    actions = ["logs:*"]
    resources = flatten([for n in local.names : [
      "arn:aws:logs:*:${local.account_id}:log-group:/aws/lambda/${n}",
      "arn:aws:logs:*:${local.account_id}:log-group:/aws/lambda/${n}:*",
      "arn:aws:logs:*:${local.account_id}:log-group:/aws/vendedlogs/${n}",
      "arn:aws:logs:*:${local.account_id}:log-group:/aws/vendedlogs/${n}:*",
      "arn:aws:logs:*:${local.account_id}:log-group:/aws/apigateway/${n}",
      "arn:aws:logs:*:${local.account_id}:log-group:/aws/apigateway/${n}:*",
    ]])
  }

  statement {
    sid = "ObservabilityAccountWide"
    actions = [
      "cloudwatch:Describe*",
      "cloudwatch:Get*",
      "cloudwatch:List*",
      "logs:Describe*",
      "logs:ListTagsForResource",
      "logs:CreateLogDelivery",
      "logs:GetLogDelivery",
      "logs:UpdateLogDelivery",
      "logs:DeleteLogDelivery",
      "logs:ListLogDeliveries",
      "logs:PutResourcePolicy",
      "logs:DescribeResourcePolicies",
      "logs:DeleteResourcePolicy",
    ]
    resources = ["*"]
  }
}

# --- IoT, Connect, FIS, Cognito, SSM -----------------------------------------

data "aws_iam_policy_document" "deploy_platform" {
  #checkov:skip=CKV_AWS_356:Statements on * are for services with no name-based ARN; see the header comment.
  #checkov:skip=CKV_AWS_111:IoT certificates, Cognito pools and FIS templates have generated ids, not names.
  #checkov:skip=CKV_AWS_109:Cognito pools have generated ids, not names.
  statement {
    sid     = "IotNamedResources"
    actions = ["iot:*"]
    resources = flatten([for n in local.names : [
      "arn:aws:iot:*:${local.account_id}:thing/${n}",
      "arn:aws:iot:*:${local.account_id}:policy/${n}",
    ]])
  }

  statement {
    sid = "IotCertificates"
    actions = [
      "iot:DescribeCertificate",
      "iot:UpdateCertificate",
      "iot:DeleteCertificate",
      "iot:AttachThingPrincipal",
      "iot:DetachThingPrincipal",
      "iot:AttachPolicy",
      "iot:DetachPolicy",
      "iot:ListAttachedPolicies",
      "iot:ListPrincipalThings",
    ]
    resources = ["arn:aws:iot:*:${local.account_id}:cert/*"]
  }

  statement {
    sid = "IotAccountWide"
    actions = [
      "iot:CreateKeysAndCertificate",
      "iot:DescribeEndpoint",
      "iot:ListThings",
      "iot:ListPolicies",
      "iot:ListCertificates",
    ]
    resources = ["*"]
  }

  # The instance and its number are created by hand; their ARN lives in SSM.
  statement {
    sid = "ConnectFlows"
    actions = [
      "connect:Describe*",
      "connect:List*",
      "connect:*ContactFlow*",
      "connect:AssociateLambdaFunction",
      "connect:DisassociateLambdaFunction",
      "connect:TagResource",
      "connect:UntagResource",
    ]
    resources = ["arn:aws:connect:us-east-1:${local.account_id}:instance/*"]
  }

  statement {
    sid = "FisTemplates"
    actions = [
      "fis:CreateExperimentTemplate",
      "fis:UpdateExperimentTemplate",
      "fis:DeleteExperimentTemplate",
      "fis:GetExperimentTemplate",
      "fis:ListExperimentTemplates",
      "fis:TagResource",
      "fis:UntagResource",
      "fis:ListTagsForResource",
    ]
    resources = ["*"]
  }

  statement {
    sid       = "CognitoPools"
    actions   = ["cognito-idp:*"]
    resources = ["arn:aws:cognito-idp:*:${local.account_id}:userpool/*"]
  }

  statement {
    sid       = "CognitoCreatePool"
    actions   = ["cognito-idp:CreateUserPool", "cognito-idp:ListUserPools"]
    resources = ["*"]
  }

  statement {
    sid = "SsmParameters"
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
      "ssm:GetParametersByPath",
      "ssm:PutParameter",
      "ssm:DeleteParameter",
      "ssm:AddTagsToResource",
      "ssm:RemoveTagsFromResource",
      "ssm:ListTagsForResource",
    ]
    resources = local.ssm_parameters
  }

  statement {
    sid       = "SsmDescribe"
    actions   = ["ssm:DescribeParameters"]
    resources = ["*"]
  }

  statement {
    sid       = "SsmSecureStringsViaSsmOnly"
    actions   = ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey"]
    resources = ["arn:aws:kms:*:${local.account_id}:key/*"]

    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = [for r in local.allowed_regions : "ssm.${r}.amazonaws.com"]
    }
  }
}

resource "aws_iam_policy" "deploy_state" {
  name        = "${var.project_name}-ci-deploy-state"
  description = "Read and write Terraform state for the core and demo stacks."
  policy      = data.aws_iam_policy_document.deploy_state.json
}

resource "aws_iam_policy" "deploy_iam" {
  name        = "${var.project_name}-ci-deploy-iam"
  description = "Manage workload roles, only with the workload boundary attached."
  policy      = data.aws_iam_policy_document.deploy_iam.json
}

resource "aws_iam_policy" "deploy_compute" {
  name        = "${var.project_name}-ci-deploy-compute"
  description = "Manage name-prefixed Lambda, Step Functions, DynamoDB, API Gateway, EventBridge, Scheduler, CloudWatch and logs."
  policy      = data.aws_iam_policy_document.deploy_compute.json
}

resource "aws_iam_policy" "deploy_platform" {
  name        = "${var.project_name}-ci-deploy-platform"
  description = "Manage IoT, Connect flows, FIS templates, Cognito and project SSM parameters."
  policy      = data.aws_iam_policy_document.deploy_platform.json
}

resource "aws_iam_role_policy_attachment" "deploy" {
  for_each = {
    state    = aws_iam_policy.deploy_state.arn
    iam      = aws_iam_policy.deploy_iam.arn
    compute  = aws_iam_policy.deploy_compute.arn
    platform = aws_iam_policy.deploy_platform.arn
  }

  role       = aws_iam_role.deploy.name
  policy_arn = each.value
}
