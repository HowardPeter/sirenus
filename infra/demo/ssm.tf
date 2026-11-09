# --- Fault flag ----------------------------------------------------------------

# Flipped at runtime by drills (put-parameter), so Terraform only sets the initial value.
# The initial value is well-formed but already expired, which the checkout code reads as "no fault".
resource "aws_ssm_parameter" "checkout_fault_flag" {
  #checkov:skip=CKV2_AWS_34:Not a secret; plain JSON fault switch read by checkout.
  name        = "/${var.project_name}/${local.env}/checkout-fault-flag"
  description = "Checkout fault switch (JSON: mode, rate, latencyMs, until). Keep latencyMs <= ${local.fault_latency_ms_max} (under the 5 s timeout). Disabled when expired."
  type        = "String"
  value       = jsonencode({ mode = "error", rate = 0, until = "1970-01-01T00:00:00Z" })

  tags = { Name = "${local.name_prefix}-checkout-fault-flag" }

  lifecycle {
    ignore_changes = [value]
  }
}
