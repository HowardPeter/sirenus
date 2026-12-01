# --- Log groups ----------------------------------------------------------------
# All under /sirenus/demo/ (not /aws/lambda/sirenus-demo-, the page alarm's sirenus:logs prefix), so
# drill logs never show up in the Incident screen.

locals {
  log_groups = {
    "drill-api"        = "${local.log_prefix}/drill-api"
    "drill-worker"     = "${local.log_prefix}/drill-worker"
    "operator-audio"   = "${local.log_prefix}/operator-audio"
    "drill-sfn"        = "${local.log_prefix}/drill-sfn"
    "drill-api-access" = "${local.log_prefix}/drill-api-access"
    "fis"              = "${local.log_prefix}/fis"
  }
}

resource "aws_cloudwatch_log_group" "drill" {
  #checkov:skip=CKV_AWS_158:Drill logs hold no secrets or user identity; AWS-managed encryption is enough.
  #checkov:skip=CKV_AWS_338:Short retention keeps demo cost down.
  for_each = local.log_groups

  name              = each.value
  retention_in_days = var.log_retention_days

  tags = merge(var.tags, { Name = "${var.name_prefix}-${each.key}" })
}
