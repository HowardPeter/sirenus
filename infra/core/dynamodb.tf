# --- M3 table ------------------------------------------------------------------
# One table: incidents, timeline events, step markers, KEY# (dedupKey) and EVT# (eventId guard)
# items, ROSTER. No index, no stream. Only EVT# items carry expiresAt (written by the engine).

resource "aws_dynamodb_table" "main" {
  #checkov:skip=CKV_AWS_28:PITR not needed (brief); incidents are re-creatable from fake events.
  #checkov:skip=CKV_AWS_119:No secrets or phone numbers in the table; AWS-owned key is enough.
  #checkov:skip=CKV2_AWS_16:On-demand billing, no capacity to autoscale.
  name         = "${local.name_prefix}-incidents"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"
  range_key    = "sk"

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  ttl {
    attribute_name = "expiresAt" # Epoch seconds.
    enabled        = true
  }

  tags = { Name = "${local.name_prefix}-incidents" }
}
