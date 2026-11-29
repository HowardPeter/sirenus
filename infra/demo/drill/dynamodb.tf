# --- Drill table ---------------------------------------------------------------
# Run items (pk RUN), one lock item (LOCK/ACTIVE) and day counters (DAY#<date>/COUNT); see the
# drill-engine design "Data Models". Separate from the core table on purpose (plugin rule).

resource "aws_dynamodb_table" "drill" {
  #checkov:skip=CKV_AWS_28:PITR off: drill runs are rebuildable demo data.
  #checkov:skip=CKV_AWS_119:AWS-owned key (default SSE) is enough for demo run records with no user identity.
  name         = "${var.name_prefix}-drill"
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
    attribute_name = "expiresAt"
    enabled        = true
  }

  point_in_time_recovery {
    enabled = false
  }

  tags = merge(var.tags, { Name = "${var.name_prefix}-drill" })
}
