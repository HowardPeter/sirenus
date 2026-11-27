# --- M6 Beacon: IoT Core ----------------------------------------------------------------
# docs/briefs/m6-beacon-infra.md §2-3. The core publishes the light state, retained, to one topic
# (contracts/device-signal: sirenus/signal). Every registered device may connect only as its own
# thing and only subscribe to / receive that topic. Devices never publish in the MVP.
#
# Trade-off (brief open question 1, accepted): the private key of each AWS-generated certificate
# is also in Terraform state (S3, encrypted). It keeps register and teardown to one apply/destroy.
#
# Teardown (brief open question 2): destroy leaves the last retained message on the topic. Clear it
# by hand (an empty retained payload deletes it):
#   aws iot-data publish --region us-east-1 --topic sirenus/signal --retain --payload ''

data "aws_iot_endpoint" "ats" {
  endpoint_type = "iot:Data-ATS"
}

# One policy shared by every device. iot:Connection.Thing.ThingName is an IoT policy variable,
# escaped as $${...} so Terraform leaves it alone.
resource "aws_iot_policy" "device" {
  name = "${local.name_prefix}-device"

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "ConnectAsOwnThing"
        Effect   = "Allow"
        Action   = "iot:Connect"
        Resource = "${local.iot_arn_prefix}:client/$${iot:Connection.Thing.ThingName}"
        Condition = {
          Bool = { "iot:Connection.Thing.IsAttached" = "true" }
        }
      },
      {
        Sid      = "SubscribeSignal"
        Effect   = "Allow"
        Action   = "iot:Subscribe"
        Resource = "${local.iot_arn_prefix}:topicfilter/${local.signal_topic}"
      },
      {
        Sid      = "ReceiveSignal"
        Effect   = "Allow"
        Action   = "iot:Receive"
        Resource = local.signal_topic_arn
      },
    ]
  })

  tags = { Name = "${local.name_prefix}-device" }
}

resource "aws_iot_thing" "device" {
  for_each = var.beacon_devices

  name = "${local.name_prefix}-${each.key}"
}

resource "aws_iot_certificate" "device" {
  for_each = var.beacon_devices

  active = true # No csr: AWS generates the key pair.
}

resource "aws_iot_thing_principal_attachment" "device" {
  for_each = var.beacon_devices

  thing     = aws_iot_thing.device[each.key].name
  principal = aws_iot_certificate.device[each.key].arn
}

resource "aws_iot_policy_attachment" "device" {
  for_each = var.beacon_devices

  policy = aws_iot_policy.device.name
  target = aws_iot_certificate.device[each.key].arn
}
