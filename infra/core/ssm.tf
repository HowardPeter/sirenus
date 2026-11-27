# --- M4 The Operator: SSM parameters --------------------------------------------------
# Names are local.ssm_prefix + a fixed suffix (services/notify-call/config.ts). These three are not
# secrets and Terraform owns their source, so they hold real values with no ignore_changes: a new
# instance, flow or voice is one apply. The source number is NOT here: scripts/seed-roster creates
# it as SecureString (PLACEHOLDER if missing) so the claimed number never reaches state.

resource "aws_ssm_parameter" "connect_instance_id" {
  #checkov:skip=CKV2_AWS_34:Connect instance id is not a secret; String keeps it readable without KMS.
  name        = local.connect_params.instance_id
  description = "Sirenus: Amazon Connect instance id for the Operator call (from the instance alias)."
  type        = "String"
  value       = data.aws_connect_instance.this.id

  tags = { Name = "${local.name_prefix}-connect-instance-id" }
}

resource "aws_ssm_parameter" "connect_operator_flow_id" {
  #checkov:skip=CKV2_AWS_34:Contact flow id is not a secret.
  name        = local.connect_params.flow_id
  description = "Sirenus: Operator contact flow id."
  type        = "String"
  value       = aws_connect_contact_flow.operator.contact_flow_id # .id is "<instance>:<flow>"

  tags = { Name = "${local.name_prefix}-connect-operator-flow-id" }
}

# Voice_Config (pinned format): one JSON object with string keys voiceId and engine. A plain String
# on purpose: a voice name is not a secret, and the P5 virtual phone backend then needs no KMS.
resource "aws_ssm_parameter" "operator_voice" {
  #checkov:skip=CKV2_AWS_34:Voice name is not a secret; P5 reads it without KMS decrypt.
  name        = local.connect_params.voice
  description = "Sirenus: Operator Voice_Config, JSON {voiceId, engine}."
  type        = "String"
  value = jsonencode({
    voiceId = var.operator_voice.id
    engine  = var.operator_voice.engine
  })

  tags = { Name = "${local.name_prefix}-operator-voice" }
}

# --- M6: Device certs in SSM (read by scripts/device-secrets.sh and scripts/fake-device) ---------
# Amazon Root CA 1 is public and is not stored here.

resource "aws_ssm_parameter" "device_cert" {
  #checkov:skip=CKV2_AWS_34:A device certificate is public; only the private key is secret.
  for_each = var.beacon_devices

  name        = "${local.device_param_prefix}/${each.key}/cert"
  description = "Sirenus M6: IoT certificate PEM of device ${each.key}."
  type        = "String"
  value       = aws_iot_certificate.device[each.key].certificate_pem

  tags = { Name = "${local.name_prefix}-device-${each.key}-cert" }
}

resource "aws_ssm_parameter" "device_key" {
  #checkov:skip=CKV_AWS_337:AWS managed key alias/aws/ssm is enough for a hackathon device key; a CMK adds cost and grants.
  for_each = var.beacon_devices

  name        = "${local.device_param_prefix}/${each.key}/key"
  description = "Sirenus M6: private key PEM of device ${each.key}."
  type        = "SecureString"
  key_id      = "alias/aws/ssm"
  value       = aws_iot_certificate.device[each.key].private_key

  tags = { Name = "${local.name_prefix}-device-${each.key}-key" }
}
