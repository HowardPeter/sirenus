// Placeholders only. Copy to secrets.h (git-ignored) and fill in, or let the
// owner's script render secrets.h from SSM. Never commit real values.
#pragma once

#define WIFI_SSID "your-wifi-ssid"
#define WIFI_PASSWORD "your-wifi-password"

// IoT data endpoint host, e.g. xxxxxxxx-ats.iot.us-east-1.amazonaws.com
#define IOT_ENDPOINT "your-iot-endpoint-host"

// Thing name, also used as the MQTT client id
#define THING_NAME "your-thing-name"

// PEM bodies go between the raw-string delimiters, headers and footers included.
#define DEVICE_CERT_PEM R"PEM(
REPLACE_WITH_DEVICE_CERTIFICATE_PEM
)PEM"

#define DEVICE_KEY_PEM R"PEM(
REPLACE_WITH_DEVICE_PRIVATE_KEY_PEM
)PEM"

// Amazon Root CA 1
#define ROOT_CA_PEM R"PEM(
REPLACE_WITH_AMAZON_ROOT_CA_1_PEM
)PEM"
