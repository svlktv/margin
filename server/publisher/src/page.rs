use std::borrow::Cow;

use serde::Deserialize;
use url::Url;

const STYLE: &str = include_str!("../../../src/scss/margin-export.css");

#[derive(Deserialize)]
pub struct Page {
    pub file: String,
    pub title: String,
    pub language: String,
    pub body: String,
}

pub fn valid_file(file: &str) -> bool {
    file == "index.html"
        || file
            .strip_prefix("page-")
            .and_then(|suffix| suffix.strip_suffix(".html"))
            .is_some_and(|number| {
                !number.is_empty()
                    && number.len() <= 6
                    && number.bytes().all(|byte| byte.is_ascii_digit())
            })
}

fn escape_text(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn filter_attribute<'a>(tag: &str, attribute: &str, value: &'a str) -> Option<Cow<'a, str>> {
    let allowed = match (tag, attribute) {
        ("a", "href") => {
            value == "#top"
                || valid_file(value)
                || value.starts_with("data:application/octet-stream;base64,")
                || Url::parse(value)
                    .is_ok_and(|url| ["http", "https", "mailto", "tel"].contains(&url.scheme()))
        }
        ("img", "src") => ["png", "jpeg", "gif", "webp", "avif", "bmp"]
            .iter()
            .any(|mime| value.starts_with(&format!("data:image/{mime};base64,"))),
        ("audio", "src") => value.starts_with("data:audio/") && value.contains(";base64,"),
        ("video", "src") => value.starts_with("data:video/") && value.contains(";base64,"),
        ("input", "type") => value == "checkbox",
        (_, "class") => ["row", "column", "task"].contains(&value),
        (_, "id") => value == "top",
        _ => true,
    };
    allowed.then_some(Cow::Borrowed(value))
}

pub fn render(page: &Page) -> String {
    let language = if !page.language.is_empty()
        && page.language.len() <= 32
        && page
            .language
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        &page.language
    } else {
        "en"
    };
    let title = escape_text(&page.title);
    let mut sanitizer = ammonia::Builder::default();
    sanitizer
        .add_tags(["main", "audio", "video", "input"])
        .add_tag_attributes("audio", ["src", "controls"])
        .add_tag_attributes("video", ["src", "controls"])
        .add_tag_attributes("input", ["type", "disabled", "checked"])
        .add_tag_attributes("a", ["download"])
        .add_generic_attributes(["class", "id"])
        .url_schemes(
            ["https", "http", "mailto", "tel", "data"]
                .into_iter()
                .collect(),
        )
        .attribute_filter(filter_attribute)
        .link_rel(Some("noreferrer"));
    let body = sanitizer.clean(&page.body);
    format!(
        "<!doctype html><html lang=\"{language}\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{title}</title><style>{STYLE}</style></head><body>{body}</body></html>"
    )
}
