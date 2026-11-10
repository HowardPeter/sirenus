# --- Logs ----------------------------------------------------------------------

resource "aws_cloudwatch_log_group" "fn" {
  #checkov:skip=CKV_AWS_158:Demo app logs hold no secrets; AWS-managed encryption is enough.
  #checkov:skip=CKV_AWS_338:Short retention keeps demo cost down.
  for_each = local.functions

  name              = "/aws/lambda/${local.name_prefix}-${each.key}"
  retention_in_days = var.log_retention_days

  tags = { Name = "${local.name_prefix}-${each.key}" }
}

# --- LOAD GENERATOR ------------------------------------------------------------

resource "aws_cloudwatch_log_group" "loadgen" {
  #checkov:skip=CKV_AWS_158:Load generator logs hold no secrets; AWS-managed encryption is enough.
  #checkov:skip=CKV_AWS_338:Short retention keeps demo cost down.
  name              = "/aws/lambda/${local.name_prefix}-loadgen"
  retention_in_days = var.log_retention_days

  tags = { Name = "${local.name_prefix}-loadgen" }
}
