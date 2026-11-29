# --- FIS on checkout -----------------------------------------------------------
# The FIS Lambda extension on checkout (root lambda.tf, from output checkout_fis) polls FisConfigs/ in
# this bucket. FIS writes a per-experiment config there while an experiment runs.

resource "aws_s3_bucket" "fis_config" {
  #checkov:skip=CKV_AWS_18:Access logs for a bucket holding throwaway FIS configs add cost for nothing.
  #checkov:skip=CKV_AWS_144:Cross-region replication is pointless for 1-day FIS configs.
  #checkov:skip=CKV_AWS_145:SSE-S3 (brief); a CMK would need KMS grants for FIS and the extension.
  #checkov:skip=CKV2_AWS_62:No event consumers.
  #checkov:skip=CKV_AWS_21:Objects expire after a day; versioning would only keep stale configs.
  bucket        = "${var.name_prefix}-fis-config-${local.account_id}"
  force_destroy = true

  tags = merge(var.tags, { Name = "${var.name_prefix}-fis-config" })
}

resource "aws_s3_bucket_public_access_block" "fis_config" {
  bucket                  = aws_s3_bucket.fis_config.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "fis_config" {
  bucket = aws_s3_bucket.fis_config.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "fis_config" {
  bucket = aws_s3_bucket.fis_config.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "fis_config" {
  bucket = aws_s3_bucket.fis_config.id

  rule {
    id     = "expire-fis-configs"
    status = "Enabled"
    filter {}
    expiration {
      days = 1
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }
}

data "aws_iam_policy_document" "fis_config_bucket" {
  statement {
    sid     = "DenyInsecureTransport"
    effect  = "Deny"
    actions = ["s3:*"]
    resources = [
      aws_s3_bucket.fis_config.arn,
      "${aws_s3_bucket.fis_config.arn}/*",
    ]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "fis_config" {
  bucket = aws_s3_bucket.fis_config.id
  policy = data.aws_iam_policy_document.fis_config_bucket.json

  depends_on = [aws_s3_bucket_public_access_block.fis_config]
}

# Layer ARN published by AWS (checkout is arm64). Never hard-coded.
data "aws_ssm_parameter" "fis_extension_layer" {
  name = "/aws/service/fis/lambda-extension/AWS-FIS-extension-arm64/1.x.x"
}

locals {
  fis_config_prefix = "FisConfigs/"

  checkout_fis_env = {
    AWS_FIS_CONFIGURATION_LOCATION     = "${aws_s3_bucket.fis_config.arn}/${local.fis_config_prefix}"
    AWS_LAMBDA_EXEC_WRAPPER            = "/opt/aws-fis/bootstrap"
    AWS_FIS_SLOW_POLL_INTERVAL_SECONDS = tostring(var.fis_slow_poll_seconds)
    AWS_FIS_POLL_MAX_WAIT_MILLISECONDS = "2000" # FIS docs recommend it with preventExecution.
  }
}

# Read-only access for the checkout role (attached in the root iam.tf).
data "aws_iam_policy_document" "checkout_fis_read" {
  statement {
    sid       = "ListFisConfigs"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.fis_config.arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["${local.fis_config_prefix}*"]
    }
  }

  statement {
    sid       = "ReadFisConfigs"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.fis_config.arn}/${local.fis_config_prefix}*"]
  }
}

# --- Experiment role -----------------------------------------------------------

data "aws_iam_policy_document" "fis_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["fis.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
  }
}

data "aws_iam_policy_document" "fis" {
  statement {
    sid       = "WriteFisConfigs"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.fis_config.arn}/${local.fis_config_prefix}*"]
  }

  statement {
    sid       = "ResolveTargetFunction"
    actions   = ["lambda:GetFunction"]
    resources = [var.checkout_function_arn]
  }

  statement {
    sid       = "ResolveTargetTags"
    actions   = ["tag:GetResources"]
    resources = ["*"] # No resource-level support.
  }

  statement {
    sid       = "StopCondition"
    actions   = ["cloudwatch:DescribeAlarms"]
    resources = [local.describe_alarms_arn]
  }

  statement {
    sid = "ExperimentLogDelivery"
    actions = [
      "logs:CreateLogDelivery",
      "logs:PutResourcePolicy",
      "logs:DescribeResourcePolicies",
      "logs:DescribeLogGroups",
    ]
    resources = ["*"] # Log delivery actions have no resource-level support.
  }
}

resource "aws_iam_role" "fis" {
  name                 = "${var.name_prefix}-fis"
  description          = "Assumed by AWS FIS to run the Nightmare Drill experiments on checkout."
  assume_role_policy   = data.aws_iam_policy_document.fis_trust.json
  permissions_boundary = var.workload_boundary_arn

  tags = merge(var.tags, { Name = "${var.name_prefix}-fis" })
}

resource "aws_iam_role_policy" "fis" {
  name   = "${var.name_prefix}-fis"
  role   = aws_iam_role.fis.id
  policy = data.aws_iam_policy_document.fis.json
}

# --- Experiment templates (one per scenario file with fault.kind = "fis") ------
# Every number (durations, percentages, delays) comes from the scenario file.

resource "aws_fis_experiment_template" "scenario" {
  for_each = local.fis_scenarios

  description = "Nightmare Drill: ${each.value.title}"
  role_arn    = aws_iam_role.fis.arn

  target {
    name           = "checkout"
    resource_type  = "aws:lambda:function"
    selection_mode = "ALL"
    resource_arns  = [var.checkout_function_arn]
  }

  dynamic "action" {
    for_each = each.value.fault.actions
    content {
      name        = action.value.name
      action_id   = action.value.action
      start_after = try(action.value.startAfter, null)

      parameter {
        key   = "duration"
        value = action.value.duration
      }

      dynamic "parameter" {
        for_each = action.value.parameters
        content {
          key   = parameter.key
          value = parameter.value
        }
      }

      target {
        key   = "Functions"
        value = "checkout"
      }
    }
  }

  stop_condition {
    source = "aws:cloudwatch:alarm"
    value  = aws_cloudwatch_metric_alarm.safety.arn
  }

  log_configuration {
    log_schema_version = 2
    cloudwatch_logs_configuration {
      log_group_arn = "${aws_cloudwatch_log_group.drill["fis"].arn}:*"
    }
  }

  tags = merge(var.tags, {
    Name               = "${var.name_prefix}-drill-${each.key}"
    "sirenus:scenario" = each.key
  })

  lifecycle {
    precondition {
      condition     = each.value.id == each.key
      error_message = "Scenario file ${each.key}.json has id \"${each.value.id}\": the id must match the file name."
    }
  }

  depends_on = [aws_iam_role_policy.fis]
}

# --- FIS service-linked role -----------------------------------------------------
# StartExperiment needs AWSServiceRoleForFIS. FIS tries to create it on first use, which the worker
# role may not do (live run 2026-11-29: AccessDenied on iam:CreateServiceLinkedRole, run failed).
# If the role already exists in the account: terraform import 'module.drill[0].aws_iam_service_linked_role.fis' \
#   arn:aws:iam::<account>:role/aws-service-role/fis.amazonaws.com/AWSServiceRoleForFIS
resource "aws_iam_service_linked_role" "fis" {
  aws_service_name = "fis.amazonaws.com"
  description      = "FIS service-linked role for Nightmare Drill experiments."
}
