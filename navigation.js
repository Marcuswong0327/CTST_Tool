// Navigation and Landing Page Logic

document.addEventListener('DOMContentLoaded', () => {
    // Handle tool button clicks
    const toolButtons = document.querySelectorAll('.tool-button');

    toolButtons.forEach(button => {
        button.addEventListener('click', (e) => {
            const toolId = button.getAttribute('data-tool');

            if (toolId === 'auto-messenger') {
                window.location.href = 'Auto-Seek-Messenger/auto-messenger.html';
            }

            if (toolId === 'talent-pool-extraction') {
                window.location.href = 'Talent-Pool-Extraction/talent-pool-extraction.html';
            }

            if (toolId === 'talent-data-enrichment') {
                window.location.href = 'Talent-Data-Enrichment/talent-data-enrichment.html';
            }
        });
    });

    // Handle Resume Extraction button
    const resumeExtractionButton = document.getElementById('resume-extraction-button');
    if (resumeExtractionButton) {
        resumeExtractionButton.addEventListener('click', () => {
            // Open the Streamlit app in a new tab
            chrome.tabs.create({
                url: 'https://resume-extraction-version-2.streamlit.app/'
            });
        });
    }
});

