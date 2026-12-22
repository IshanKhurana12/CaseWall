export function isValidIndianMobile(value) {
  return /^[6-9]\d{9}$/.test(String(value ?? "").trim());
}

export function isValidEmail(value) {
  const email = String(value ?? "").trim();
  if (email.length > 254) return false;

  const at = email.indexOf("@");
  if (at <= 0 || at !== email.lastIndexOf("@")) return false;

  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (
    local.length > 64 ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..") ||
    !/^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(local)
  ) {
    return false;
  }

  const labels = domain.split(".");
  if (
    labels.length < 2 ||
    labels.some((label) => label.length > 63 || !/^[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?$/i.test(label)) ||
    !/^[A-Z]{2,63}$/i.test(labels[labels.length - 1])
  ) {
    return false;
  }

  return true;
}
