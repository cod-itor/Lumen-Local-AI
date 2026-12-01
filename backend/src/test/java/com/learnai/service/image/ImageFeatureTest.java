package com.learnai.service.image;

import com.learnai.client.AiFeatures;
import com.learnai.client.AiServiceClient;
import com.learnai.dto.request.ImageRequests;
import com.learnai.harness.TurnContext;
import com.learnai.repository.DocumentRepository;
import com.learnai.repository.ImageRepository;
import com.learnai.repository.ImageSessionRepository;
import com.learnai.repository.JobRepository;
import com.learnai.storage.FileStorage;
import org.junit.jupiter.api.Test;

import java.util.UUID;

import static com.learnai.FeatureTestSupport.JSON;
import static com.learnai.FeatureTestSupport.answers;
import static com.learnai.FeatureTestSupport.assertUnavailable;
import static com.learnai.FeatureTestSupport.caps;
import static com.learnai.FeatureTestSupport.props;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;

/** Image jobs for a feature that is off are refused before a session, image or job is read or written. */
class ImageFeatureTest {

    private static final UUID USER = UUID.randomUUID();

    private final ImageSessionRepository sessions = mock(ImageSessionRepository.class);
    private final ImageRepository images = mock(ImageRepository.class);
    private final DocumentRepository documents = mock(DocumentRepository.class);
    private final JobRepository jobs = mock(JobRepository.class);
    private final AiServiceClient ai = mock(AiServiceClient.class);
    private final ImageService service = new ImageService(sessions, images, documents, jobs, mock(FileStorage.class),
            ai, new AiFeatures(ai), mock(TurnContext.class), props(), JSON);

    private void nothingTouched() {
        verifyNoInteractions(sessions, images, documents, jobs);
    }

    @Test
    void generateRefusedWhileImagesAreOff() {
        answers(ai, caps("""
                {"images":false,"bgRemoval":true}"""));
        assertUnavailable(catchThrowable(() -> service.generate(USER, new ImageRequests.Generate(UUID.randomUUID(),
                        "a cat on a sofa", null, "SQUARE", 1, null, null))), "images",
                "Image generation is not installed on this computer. Run ./setup.sh and tick Image generation.");
        nothingTouched();
    }

    @Test
    void variationsRefusedWhileImagesAreOff() {
        answers(ai, caps("""
                {"images":false,"bgRemoval":true}"""));
        assertUnavailable(catchThrowable(() -> service.variations(USER, UUID.randomUUID(),
                new ImageRequests.Variations(2))), "images", AiFeatures.Feature.IMAGES.message);
        nothingTouched();
    }

    @Test
    void backgroundRemovalRefusedWhileItIsOff() {
        answers(ai, caps("""
                {"images":true,"bgRemoval":false}"""));
        assertUnavailable(catchThrowable(() -> service.removeBackground(USER, UUID.randomUUID())), "bgRemoval",
                "Background removal is not installed on this computer. Run ./setup.sh and tick Background removal.");
        nothingTouched();
    }
}
