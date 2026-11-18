# --- M4 The Operator: Amazon Connect -------------------------------------------------
# The instance and its claimed number stay outside Terraform: read through the data source only,
# never imported, so destroy or a force-new change can never release the number. plan fails early
# if the alias does not exist. The alias comes from a git-ignored tfvars file or TF_VAR_*.

data "aws_connect_instance" "this" {
  instance_alias = var.connect_instance_alias
}

# --- Flow_Lambda: association + resource policy -------------------------------------

resource "aws_lambda_permission" "connect_flow_ack" {
  statement_id   = "AllowConnectInstanceInvoke"
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.fn["operator-flow-ack"].function_name
  principal      = "connect.amazonaws.com"
  source_account = data.aws_caller_identity.current.account_id
  source_arn     = data.aws_connect_instance.this.arn
}

resource "aws_connect_lambda_function_association" "flow_ack" {
  instance_id  = data.aws_connect_instance.this.id
  function_arn = aws_lambda_function.fn["operator-flow-ack"].arn
}

# --- Operator contact flow ------------------------------------------------------------
# Built from templates/operator-flow.json.tftpl (started from the P0 spike flow,
# lambda-spike-ack-flow.json, which is kept as evidence and not deployed). Connect validates the
# content on create/update, so a bad block or an unassociated Lambda fails apply, not the call.
# A content change updates in place and keeps contact_flow_id. Console-only edits are overwritten
# by the next apply: export the flow and copy its Actions back into the template instead.

resource "aws_connect_contact_flow" "operator" {
  instance_id = data.aws_connect_instance.this.id
  name        = "${local.name_prefix}-operator"
  description = "Sirenus Operator: plays the Script attribute, key 1 acks through operator-flow-ack, key 9 replays."
  type        = "CONTACT_FLOW"

  content = templatefile("${path.module}/templates/operator-flow.json.tftpl", {
    flow_ack_lambda_arn = aws_lambda_function.fn["operator-flow-ack"].arn
    voice_mode          = var.operator_voice_mode
    voice_id            = var.operator_voice.id
    voice_engine        = var.operator_voice.engine
  })

  tags = { Name = "${local.name_prefix}-operator" }

  # Connect rejects a flow that invokes a Lambda not associated with the instance.
  depends_on = [
    aws_connect_lambda_function_association.flow_ack,
    aws_lambda_permission.connect_flow_ack,
  ]
}
